// A solid from Fusion as a flat part: its outline, the holes through it and
// the pockets in its top, each with a depth.
//
// Looking straight down, the faces that can be seen cover the part like tiles.
// So the lines between tiles of different heights are all there is to draw,
// and each area's height is the height of the face it came from. Nothing
// depends on which features made the part in Fusion.
//
// What a router can't cut from the top, and sloped or rounded faces, are left
// as full material and said so. A part that then doesn't add up to the volume
// Fusion gave is refused, so a misread can't become a toolpath.

import type { Vec } from '../core/geometry';
import { createDocument } from '../core/model';
import { findLoops, findRegions, pointInPolygon, regionArea, type Region } from '../core/regions';
import { addCurves } from '../core/sketchCommands';
import { convert, mergeLines, pointOn, polyline, tidy, toCommand, type Curve } from './curves';
import type { FusionBody, FusionFace } from './read';

/** A closed area, by the places of its curves in FlatPart.curves. */
export interface Area {
  readonly outer: readonly number[];
  readonly holes: readonly (readonly number[])[];
}

export interface FlatPart {
  /** mm, before it is turned or placed; the corner of the box around it is at 0,0. */
  readonly width: number;
  readonly length: number;
  readonly thickness: number;
  readonly curves: readonly Curve[];
  /** The part from above, less the holes through it. */
  readonly body: readonly Area[];
  /** Areas lower than the top, deepest last; `depth` is from the top. */
  readonly pockets: readonly { readonly depth: number; readonly areas: readonly Area[] }[];
  /** What didn't come across. */
  readonly notes: readonly string[];
}

const Z = 0.001;
/** How far to each side of a line to look, mm. */
const SIDE = 0.01;

interface Tile {
  readonly z: number;
  readonly flat: boolean;
  /** Its edges as short straight pieces, in no order. */
  readonly pieces: readonly (readonly [Vec, Vec])[];
  readonly box: readonly [number, number, number, number];
}

/** Inside if a line to the right crosses the edges an odd number of times. */
function covers(t: Tile, [x, y]: Vec): boolean {
  if (x < t.box[0] || y < t.box[1] || x > t.box[2] || y > t.box[3]) return false;
  let odd = false;
  for (const [a, b] of t.pieces) if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) odd = !odd;
  return odd;
}

/** A point well inside an area: the middle of the widest gap along a few level lines. */
export function middleOf(r: Region): Vec | null {
  const polys = [r.outer.polygon, ...r.holes.map((h) => h.polygon)];
  const ys = r.outer.polygon.map((p) => p[1]);
  const [lo, hi] = [Math.min(...ys), Math.max(...ys)];
  let best: Vec | null = null;
  let wide = 0;
  for (const f of [0.5003, 0.3571, 0.6421, 0.2113, 0.7887, 0.1009, 0.8991, 0.0307, 0.9693]) {
    const y = lo + (hi - lo) * f;
    const xs = polys
      .flatMap((poly) => poly.flatMap((a, i) => {
        const b = poly[(i + 1) % poly.length]!;
        return a[1] > y !== b[1] > y ? [((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]] : [];
      }))
      .sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const w = xs[i + 1]! - xs[i]!;
      if (w > wide) [wide, best] = [w, [(xs[i]! + xs[i + 1]!) / 2, y]];
    }
  }
  return best;
}

/** Turned over about its length, for a part whose pockets face down. */
function turnedOver(b: FusionBody): FusionFace[] {
  const [w, , t] = b.size;
  const m = ([x, y]: Vec): Vec => [w - x, y];
  return b.faces.map((f) => ({
    ...f,
    up: !f.up,
    z: [t - f.z[1], t - f.z[0]],
    edges: f.edges.map((c) => {
      switch (c.t) {
        case 'line':
          return { ...c, a: m(c.a), b: m(c.b) };
        case 'arc':
          return { ...c, c: m(c.c), a: m(c.a), b: m(c.b), m: m(c.m) };
        case 'circle':
          return { ...c, c: m(c.c) };
        default:
          return { ...c, p: c.p.map(m) };
      }
    }),
  }));
}

/** Faces that can only be cut from below. */
const below = (faces: readonly FusionFace[]) => faces.filter((f) => !f.up && f.flat && f.z[0] > Z);

/** The body as a flat part, or why it can't be one. */
export function flatten(b: FusionBody): FlatPart | string {
  const [width, length, t] = b.size;
  const over = turnedOver(b);
  // The side with the pockets goes up.
  const faces = below(over).length < below(b.faces).length ? over : b.faces;
  const notes: string[] = [];
  const hidden = below(faces).length > 0;
  if (hidden) notes.push('Cuts in the bottom left out');
  const seen = faces.filter((f) => f.up);
  if (!seen.some((f) => f.flat && Math.abs(f.z[1] - t) < Z)) return 'No flat top';
  if (faces.some((f) => !f.flat)) notes.push('Sloped and rounded edges left square');

  const tiles = seen.map((f): Tile & { curves: Curve[] } => {
    const curves = f.edges.flatMap(convert);
    const pieces = curves.flatMap((c) => {
      const p = polyline(c);
      return p.slice(1).map((q, i) => [p[i]!, q] as const);
    });
    const xs = pieces.flatMap(([p, q]) => [p[0], q[0]]);
    const ys = pieces.flatMap(([p, q]) => [p[1], q[1]]);
    return { z: f.z[1], flat: f.flat, pieces, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], curves };
  });
  /** Height of the part at a point: the highest face there, or null where there is none. */
  const height = (p: Vec): number | null => {
    let z: number | null = null;
    for (const f of tiles) if ((z === null || f.z > z) && covers(f, p)) z = f.z;
    return z;
  };
  const same = (a: number | null, c: number | null) => a === c || (a !== null && c !== null && Math.abs(a - c) < Z);
  // Only lines with a different height on each side are part of the drawing.
  const curves = mergeLines(
    tidy(tiles.flatMap((f) => f.curves)).filter((c) => {
      const [p, q] = [pointOn(c, 0.499), pointOn(c, 0.501)];
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
      const [mx, my] = pointOn(c, 0.5);
      const [nx, ny] = [(-(q[1] - p[1]) / l) * SIDE, ((q[0] - p[0]) / l) * SIDE];
      return !same(height([mx + nx, my + ny]), height([mx - nx, my - ny]));
    }),
  );

  const drawn = curves.length ? addCurves(createDocument(), { type: 'addCurves', ...toCommand(curves) }) : null;
  if (!drawn?.ok) return 'Its outline can’t be read';
  const ids = new Map(Object.keys(drawn.doc.sketch.curves).map((id, i) => [id, i]));
  const place = (list: readonly string[]) => list.map((id) => ids.get(id)!);
  const regions = findRegions(findLoops(drawn.doc, true)).map((r) => {
    const m = middleOf(r);
    return { r, z: m && height(m) };
  });
  const encloses = (o: Region, i: Region) => o !== i && o.outer.area > i.outer.area && middleOf(i) !== null && pointInPolygon(middleOf({ ...i, holes: [] })!, o.outer.polygon);

  const solid = regions.filter((x) => x.z !== null);
  const open = regions.filter((x) => x.z === null);
  // Whole pieces: an outline with everything in it, less the holes right through.
  const parentOf = (x: (typeof regions)[number]) => regions.filter((o) => encloses(o.r, x.r)).sort((a, c) => a.r.outer.area - c.r.outer.area)[0];
  const tops = solid.filter((x) => (parentOf(x)?.z ?? null) === null);
  const body = tops.map(({ r }): Area => ({
    outer: place(r.outer.curveIds),
    holes: open
      .filter((h) => encloses(r, h.r))
      .filter((h) => !open.some((o) => o !== h && encloses(o.r, h.r) && encloses(r, o.r)))
      .map((h) => place(h.r.outer.curveIds)),
  }));
  const depths = new Map<number, Area[]>();
  let volume = 0;
  for (const { r, z } of solid) {
    volume += regionArea(r) * z!;
    const depth = Math.round((t - z!) * 1e4) / 1e4;
    if (depth < Z) continue;
    depths.set(depth, [...(depths.get(depth) ?? []), { outer: place(r.outer.curveIds), holes: r.holes.map((h) => place(h.curveIds)) }]);
  }

  const polys = tops.flatMap((x) => x.r.outer.polygon);
  const span = (i: 0 | 1) => [Math.min(...polys.map((p) => p[i])), Math.max(...polys.map((p) => p[i]))] as const;
  const [x, y] = polys.length ? [span(0), span(1)] : [[0, 0] as const, [0, 0] as const];
  // Rounded over completely, an edge has no line of its own from above.
  if (Math.abs(x[0]) > 0.05 || Math.abs(y[0]) > 0.05 || Math.abs(x[1] - width) > 0.05 || Math.abs(y[1] - length) > 0.05) return 'Its outline is rounded over';
  // Left-out cuts only ever add material.
  const extra = volume / b.volume - 1;
  if (Math.abs(extra) > 0.003 && (extra < 0 || notes.length === 0)) return 'It can’t be read as a flat part';
  return {
    width,
    length,
    thickness: Math.round(t * 1e4) / 1e4,
    curves,
    body,
    pockets: [...depths].sort((a, c) => a[0] - c[0]).map(([depth, areas]) => ({ depth, areas })),
    notes,
  };
}
