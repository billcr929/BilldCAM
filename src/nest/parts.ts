// From the sketch to parts and back: which closed shapes are parts, what is
// drawn on each, and the command that puts a layout into the job.

import { FillRule, intersect, union, type Paths64 } from 'clipper2-ts';
import { rotateAbout, type Affine } from '../core/editCommands';
import { encloses, findLoops, pointInPolygon, type Loop } from '../core/regions';
import type { Vec } from '../core/geometry';
import { isSplit } from '../core/areas';
import { edgeCurves } from '../core/keys';
import type { BilldDocument, BuildStep, Sheets } from '../core/model';
import { BOARD_GAP, curvesOnBoard } from '../cam/boards';
import type { ApplyNest, NestMove } from '../core/nestCommand';
import { SCALE } from '../core/solid';
import { curvePolyline, resolveCurve } from '../core/sketchQuery';
import { areaOf } from './convex';
import type { NestInput, NestResult } from './engine';

export interface Part {
  /** Its outline's curve ids: stays the same when the part moves. */
  readonly key: string;
  /** The step that makes it, or null when nothing is built from it yet. */
  readonly step: string | null;
  /** Every curve that belongs to it. */
  readonly curveIds: readonly string[];
  /** Outer edge, mm, where it is drawn now. */
  readonly outline: readonly (readonly Vec[])[];
  readonly width: number;
  readonly height: number;
}

export interface Found {
  readonly parts: readonly Part[];
  /** Parts that weren't picked, so they stay where they are. */
  readonly rest: readonly Part[];
  /** The rectangle drawn around the parts to show the sheet, if there is one. */
  readonly sheet: Sheets['box'] | null;
}

type Box = { minX: number; minY: number; maxX: number; maxY: number };
const boxOf = (pts: Iterable<Vec>): Box => {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const [x, y] of pts) {
    b.minX = Math.min(b.minX, x);
    b.minY = Math.min(b.minY, y);
    b.maxX = Math.max(b.maxX, x);
    b.maxY = Math.max(b.maxY, y);
  }
  return b;
};
const touch = (a: Box, b: Box) => a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;
const toPath = (l: Loop): Paths64 => [l.polygon.map(([x, y]) => ({ x: Math.round(x * SCALE), y: Math.round(y * SCALE) }))];
const area = (p: Paths64) => p.reduce((s, q) => s + areaOf(q), 0) / (SCALE * SCALE);

/**
 * The parts in the sketch: every closed shape that isn't inside another.
 * Shapes that overlap, share a line, or are joined into one body by a step are
 * one part. A rectangle drawn around the parts to show the sheet is not a part.
 * With curves picked, only the parts they belong to are nested.
 */
export function findParts(doc: BilldDocument, picked: ReadonlySet<string>): Found {
  const loops = findLoops(doc, true).map((l) => ({ l, box: boxOf(l.polygon) }));
  const inside = (o: (typeof loops)[number], i: (typeof loops)[number]) => o !== i && o.l.area > i.l.area && touch(o.box, i.box) && encloses(o.l, i.l);
  // An area between crossing lines counts for every shape it has an edge of.
  const picks = (steps: readonly BuildStep[]) => {
    const keys = steps.flatMap((s) => s.profiles.map((p) => p.key));
    const edges = new Set(keys.filter(isSplit).flatMap(edgeCurves));
    const whole = new Set(keys);
    return { has: (l: Loop) => whole.has(l.key) || l.curveIds.some((id) => edges.has(id)) };
  };
  const extrudes = doc.steps.filter((s) => s.kind === 'extrude');
  const used = picks(doc.steps);
  const extruded = picks(extrudes);
  const whole = (l: Loop) => l.curveIds.every((id) => picked.has(id));
  const isSheet = (o: (typeof loops)[number]) =>
    !used.has(o.l) && loops.some((i) => (extruded.has(i.l) || (whole(i.l) && !whole(o.l))) && inside(o, i));
  const shapes = loops.filter((o) => !isSheet(o));
  const drawn = loops.filter((o) => !shapes.includes(o)).sort((a, b) => b.l.area - a.l.area)[0];
  const sheet = drawn ? drawn.box : null;
  const top = shapes.filter((i) => !shapes.some((o) => inside(o, i)));

  // Join shapes that make one part.
  const group = top.map((_, i) => i);
  const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i]!)));
  const stepsOf = (l: Loop) => extrudes.filter((s) => picks([s]).has(l)).map((s) => s.id);
  top.forEach((a, i) => {
    for (let j = i + 1; j < top.length; j++) {
      const b = top[j]!;
      if (root(i) === root(j) || !touch(a.box, b.box)) continue;
      const shares = a.l.curveIds.some((id) => b.l.curveIds.includes(id));
      const overlaps = () => area(intersect(toPath(a.l), toPath(b.l), FillRule.NonZero)) > 0.01;
      const oneBody = () => stepsOf(a.l).some((s) => stepsOf(b.l).includes(s)) && union([...toPath(a.l), ...toPath(b.l)], FillRule.NonZero).length === 1;
      if (shares || overlaps() || oneBody()) group[root(j)] = root(i);
    }
  });
  const members = new Map<number, (typeof top)[number][]>();
  top.forEach((t, i) => members.set(root(i), [...(members.get(root(i)) ?? []), t]));

  // Everything drawn inside a part goes with it.
  const taken = new Set(shapes.length < loops.length ? loops.filter((l) => !shapes.includes(l)).flatMap((l) => l.l.curveIds) : []);
  for (const t of top) for (const id of t.l.curveIds) taken.add(id);
  const loose = Object.values(doc.sketch.curves)
    .filter((c) => !taken.has(c.id))
    .map((c) => {
      const pts = curvePolyline(resolveCurve(doc.sketch, c), 0.1);
      const m = Math.floor(pts.length / 2);
      const mid: Vec = pts.length % 2 ? pts[m]! : [(pts[m - 1]![0] + pts[m]![0]) / 2, (pts[m - 1]![1] + pts[m]![1]) / 2];
      return { id: c.id, pts: [mid, pts[0]!, pts[pts.length - 1]!] };
    });
  const parts = [...members.values()].map((ms): Part => {
    const ids = new Set(ms.flatMap((m) => m.l.curveIds));
    const box = boxOf(ms.flatMap((m) => m.l.polygon));
    for (const c of loose) {
      if (ids.has(c.id) || taken.has(c.id)) continue;
      if (c.pts.some((p) => p[0] >= box.minX && p[0] <= box.maxX && p[1] >= box.minY && p[1] <= box.maxY && ms.some((m) => pointInPolygon(p, m.l.polygon)))) {
        ids.add(c.id);
        taken.add(c.id);
      }
    }
    const step = extrudes.find((s) => ms.some((m) => picks([s]).has(m.l)));
    return {
      key: ms.map((m) => m.l.key).sort().join('+'),
      step: step?.name ?? null,
      curveIds: [...ids],
      outline: ms.map((m) => m.l.polygon),
      width: box.maxX - box.minX,
      height: box.maxY - box.minY,
    };
  });
  if (picked.size === 0) return { parts, rest: [], sheet };
  const on = (p: Part) => p.curveIds.some((id) => picked.has(id));
  return { parts: parts.filter(on), rest: parts.filter((p) => !on(p)), sheet };
}

/**
 * The parts to nest on the open board: the picked ones, wherever they are;
 * with nothing picked, every part that isn't lying on another board.
 */
export function partsToNest(doc: BilldDocument, picked: ReadonlySet<string>): Found {
  const found = findParts(doc, picked);
  const others = (doc.boards ?? []).filter((b) => b.setup !== null).map((b) => new Set(curvesOnBoard(doc, b.id)));
  if (picked.size > 0 || others.length === 0) return found;
  const elsewhere = (p: Part) => others.some((o) => p.curveIds.some((id) => o.has(id)));
  return { ...found, parts: found.parts.filter((p) => !elsewhere(p)), rest: found.parts.filter(elsewhere) };
}

export interface NestSettings {
  /** The first sheet. */
  readonly box: Sheets['box'];
  readonly gap: number;
  readonly edge: number;
  readonly angles: readonly number[];
}


/** Distance between sheets: as it is when the sheets haven't changed, so parts left alone stay on theirs. */
export function pitchFor(doc: BilldDocument, box: Sheets['box']): number {
  const w = box.maxX - box.minX;
  const s = doc.sheets;
  return s && Math.abs(s.box.maxX - s.box.minX - w) < 1e-6 ? s.pitch : w + BOARD_GAP;
}

/** What the nester is asked, or why it can't be. Quantities are in the order of `found.parts`. */
export function nestInput(doc: BilldDocument, found: Found, qty: readonly number[], s: NestSettings): NestInput | string {
  const width = s.box.maxX - s.box.minX;
  const length = s.box.maxY - s.box.minY;
  const fixed: NestInput['fixed'][number][] = [];
  const pitch = pitchFor(doc, s.box);
  const count = doc.sheets?.count ?? 1;
  const resized = doc.sheets && doc.sheets.count > 1 && pitch !== doc.sheets.pitch;
  // A part left at none stays put too.
  for (const p of [...found.rest, ...found.parts.filter((_, i) => qty[i] === 0)]) {
    const b = boxOf(p.outline.flat());
    // Parts beside the sheets are out of the way.
    for (let k = 0; k < count; k++) {
      const x = s.box.minX + k * pitch;
      if (!touch(b, { minX: x, maxX: x + width, minY: s.box.minY, maxY: s.box.maxY })) continue;
      if (resized) return 'The sheet size changed. Nest every part.';
      fixed.push({ sheet: k, outline: p.outline.map((poly) => poly.map(([px, py]) => [px - x, py - s.box.minY] as const)) });
    }
  }
  return { parts: found.parts.map((p, i) => ({ outline: p.outline, qty: qty[i] ?? 1 })), fixed, width, length, gap: s.gap, edge: s.edge, angles: s.angles };
}

/** The polylines of everything on a part, for drawing it somewhere else. */
export function partLines(doc: BilldDocument, part: Part): (readonly Vec[])[] {
  return part.curveIds.flatMap((id) => {
    const c = doc.sketch.curves[id];
    return c ? [curvePolyline(resolveCurve(doc.sketch, c), 0.1)] : [];
  });
}

/** Where a placement puts a part, as a sketch transform. */
export function placementMove(p: { sheet: number; angle: number; x: number; y: number }, box: Sheets['box'], pitch: number): Affine {
  const [a, b, c, d] = rotateAbout([0, 0], p.angle);
  return [a, b, c, d, p.x + box.minX + p.sheet * pitch, p.y + box.minY];
}

/** The command that puts a layout into the job. */
export function nestCommand(doc: BilldDocument, found: Found, r: NestResult, box: Sheets['box'], rekey?: ApplyNest['rekey']): ApplyNest {
  const pitch = pitchFor(doc, box);
  const seen = new Set<number>();
  const moves = [...r.placed]
    .sort((a, b) => a.sheet - b.sheet || a.copy - b.copy)
    .map((p): NestMove => {
      // The drawn part takes the first place; the rest are copies.
      const copy = seen.has(p.part);
      seen.add(p.part);
      return { ids: found.parts[p.part]!.curveIds, m: placementMove(p, box, pitch), copy };
    });
  return { type: 'applyNest', sheets: { count: r.sheets, pitch, active: 0, box }, moves, ...(rekey ? { rekey } : {}) };
}
