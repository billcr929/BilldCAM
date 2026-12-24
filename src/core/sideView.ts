// A part seen from one of its sides: the shape it has once it is stood up on
// the machine with that side on top. Pure geometry; what a side setup keeps in
// the job is in followSides.ts.
//
// The model is a stack of flat slabs (solid.ts). Looked at from the side, every
// slab is a row of rectangles: how far the part reaches along the side, by the
// slab's height. Those rectangles change with the depth from the side, so the
// stood-up part is a stack of slabs again, now stacked from the far side of the
// part to the picked one, and everything that works on the model works on it.
//
// Lengths are Clipper units (micrometres) until they are handed over.

import { ClipType, EndType, FillRule, JoinType, PolyTree64, booleanOpWithPolyTree, difference, inflatePaths, intersect, union, type Paths64, type PolyPath64 } from 'clipper2-ts';
import type { Vec } from './geometry';

const SCALE = 1000;
/** Levels closer than this (µm) are the same flat face: turning a part leaves rounding behind. */
const SAME = 3;
/** Shortest edge (µm) that counts as a flat face. */
const FLAT_MIN = 1000;
/** Slices of a curved or slanted side for the 3D view: this thick (µm), and no more than this many. */
const SLICE = 250;
const MAX_SLICES = 60;

export interface SlabLike {
  readonly z0: number;
  readonly z1: number;
  readonly paths: Paths64;
}

export interface SideBody {
  /** The stood-up part, mm: its front left corner at 0, 0 and the far side of it at height 0. */
  readonly slabs: readonly SlabLike[];
  /** Its size as it stands, mm: X, Y, and up. */
  readonly w: number;
  readonly l: number;
  readonly h: number;
}

const inside = (x: number, y: number, path: Paths64[number]) => {
  let c = false;
  for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
    const a = path[i]!;
    const b = path[j]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
};
const within = (x: number, y: number, paths: Paths64) => paths.reduce((n, p) => (inside(x, y, p) ? !n : n), false);

/** Each separate part of a model, seen from above: its outline, then its holes. */
export function partsFromAbove(slabs: readonly SlabLike[]): Paths64[] {
  let all: Paths64 = [];
  for (const s of slabs) all = union(all, s.paths, FillRule.NonZero);
  const tree = new PolyTree64();
  booleanOpWithPolyTree(ClipType.Union, all, [], tree, FillRule.NonZero);
  const out: Paths64[] = [];
  const walk = (node: PolyPath64) => {
    for (let i = 0; i < node.count; i++) {
      const outer = node.child(i);
      const part: Paths64 = [outer.poly ?? []];
      for (let j = 0; j < outer.count; j++) {
        part.push(outer.child(j).poly ?? []);
        walk(outer.child(j));
      }
      out.push(part);
    }
  };
  walk(tree);
  return out;
}

export interface Facing {
  readonly part: Paths64;
  /** Unit vector square to the edge, pointing away from the part. */
  readonly out: Vec;
}

/** The part a straight edge is on the outside of, and which way it faces; null when it isn't. */
export function facing(parts: readonly Paths64[], a: Vec, b: Vec): Facing | null {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len * SCALE < 1) return null;
  const n: Vec = [(b[1] - a[1]) / len, (a[0] - b[0]) / len];
  // A cut may have taken part of the edge away, so look in a few places.
  for (const t of [0.5, 0.25, 0.75, 0.12, 0.88, 0.37, 0.63, 0.03, 0.97]) {
    const x = (a[0] + (b[0] - a[0]) * t) * SCALE;
    const y = (a[1] + (b[1] - a[1]) * t) * SCALE;
    const off = 20;
    const at = (s: number) => parts.find((p) => within(x + n[0] * off * s, y + n[1] * off * s, p));
    const [right, left] = [at(1), at(-1)];
    if (!right === !left) continue;
    const s = right ? -1 : 1;
    const part = (right ?? left)!;
    // The wall of a hole faces the part itself: no bit gets there from outside.
    if (inside(x + n[0] * off * s, y + n[1] * off * s, part[0]!)) continue;
    return { part, out: [n[0] * s, n[1] * s] };
  }
  return null;
}

type Span = [number, number];

/** Overlapping stretches joined. */
function join(spans: Span[]): Span[] {
  spans.sort((p, q) => p[0] - q[0]);
  const out: Span[] = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
    else if (s[1] > s[0]) out.push([...s]);
  }
  return out;
}

interface Row {
  z0: number;
  z1: number;
  /** Edges in the turned frame: x along the side, w towards it. */
  edges: { x0: number; w0: number; x1: number; w1: number }[];
}

/** The stretches along the side that the part covers somewhere between two depths. No corner lies between them. */
function covered(row: Row, lo: number, hi: number): Span[] {
  const at = (e: Row['edges'][number], w: number) => (e.w1 === e.w0 ? e.x0 : e.x0 + ((e.x1 - e.x0) * (w - e.w0)) / (e.w1 - e.w0));
  const mid = (lo + hi) / 2;
  const hits = row.edges
    .filter((e) => Math.min(e.w0, e.w1) < mid && Math.max(e.w0, e.w1) > mid)
    .map((e) => ({ mid: at(e, mid), lo: at(e, lo), hi: at(e, hi) }))
    .sort((p, q) => p.mid - q.mid);
  const out: Span[] = [];
  for (let i = 0; i + 1 < hits.length; i += 2) out.push([Math.min(hits[i]!.lo, hits[i]!.hi), Math.max(hits[i + 1]!.lo, hits[i + 1]!.hi)]);
  return out;
}

/**
 * Stand a part up with the side facing `out` on top. The side runs along X and
 * the part's thickness along Y; `turned` turns that a quarter turn.
 *
 * Only flat faces square to the view can be cut to a depth from here. What is
 * curved or slanted is left as full wood (`solid`), so nothing is ever cut into
 * it by mistake; without `solid` it is sliced fine enough to look right.
 */
export function standUp(slabs: readonly SlabLike[], { part, out }: Facing, turned: boolean, solid: boolean): SideBody | null {
  const [nx, ny] = out;
  // A hair wider, so rounding can't shave the part.
  const mine = inflatePaths(part, 10, JoinType.Miter, EndType.Polygon);
  const rows: Row[] = [];
  const flats: number[] = [];
  const corners: number[] = [];
  for (const s of slabs) {
    const edges: Row['edges'] = [];
    for (const path of intersect(s.paths, mine, FillRule.NonZero)) {
      const pts = path.map((p) => ({ x: -p.x * ny + p.y * nx, w: p.x * nx + p.y * ny }));
      const n = pts.length;
      const vec = (i: number): Vec => [pts[(i + 1) % n]!.x - pts[(i + n) % n]!.x, pts[(i + 1) % n]!.w - pts[(i + n) % n]!.w];
      for (let i = 0; i < n; i++) {
        const a = pts[i]!;
        const b = pts[(i + 1) % n]!;
        edges.push({ x0: a.x, w0: a.w, x1: b.x, w1: b.w });
        corners.push(a.w);
        const v = vec(i);
        const len = Math.hypot(...v);
        if (len < FLAT_MIN || Math.abs(v[1]) > SAME) continue;
        // One of the short lines a curve is drawn with is no flat face: its neighbours carry on nearly straight and are as long.
        const curve = [vec(i - 1 + n), vec(i + 1)].every((q) => {
          const l = Math.hypot(...q);
          return l > len / 4 && (q[0] * v[0] + q[1] * v[1]) / (l * len) > 0.94 && Math.abs(q[0] * v[1] - q[1] * v[0]) / len > SAME;
        });
        if (!curve) flats.push((a.w + b.w) / 2);
      }
    }
    if (edges.length) rows.push({ z0: Math.round(s.z0 * SCALE), z1: Math.round(s.z1 * SCALE), edges });
  }
  if (rows.length === 0) return null;

  /** Sorted, with ones as good as the same made one. */
  const levels = (list: number[]) => list.sort((p, q) => p - q).filter((v, i, all) => i === 0 || v - all[i - 1]! > SAME);
  corners.sort((p, q) => p - q);
  const wMin = corners[0]!;
  const wMax = corners[corners.length - 1]!;
  const faces = [wMin, ...levels(flats).filter((v) => v - wMin > SAME && wMax - v > SAME), wMax];
  const stops = levels([...corners]);
  const bands: { lo: number; hi: number; spans: Span[][] }[] = [];
  for (let i = 0; i + 1 < faces.length; i++) {
    const [lo, hi] = [faces[i]!, faces[i + 1]!];
    const cuts = [lo, ...stops.filter((v) => v - lo > SAME && hi - v > SAME), hi];
    if (solid || cuts.length === 2) {
      const straight = rows.map((r) => join(cuts.slice(1).flatMap((v, k) => covered(r, cuts[k]! + SAME, v - SAME))));
      const mid = (lo + hi) / 2;
      const same = rows.every((r, k) => {
        const here = join(covered(r, mid, mid));
        return here.length === straight[k]!.length && here.every((s, j) => Math.abs(s[0] - straight[k]![j]![0]) < SAME && Math.abs(s[1] - straight[k]![j]![1]) < SAME);
      });
      if (solid || same) {
        bands.push({ lo, hi, spans: straight });
        continue;
      }
    }
    const steps = Math.max(1, Math.ceil((hi - lo) / Math.max(SLICE, (wMax - wMin) / MAX_SLICES)));
    for (let k = 0; k < steps; k++) {
      const [a, b] = [lo + ((hi - lo) * k) / steps, lo + ((hi - lo) * (k + 1)) / steps];
      bands.push({ lo: a, hi: b, spans: rows.map((r) => join(covered(r, (a + b) / 2, (a + b) / 2))) });
    }
  }

  const every = bands.flatMap((b) => b.spans.flat(2));
  if (every.length === 0) return null;
  const xMin = Math.round(every.reduce((m, v) => Math.min(m, v), Infinity));
  const xMax = Math.round(every.reduce((m, v) => Math.max(m, v), -Infinity));
  const zMin = Math.min(...rows.map((r) => r.z0));
  const zMax = Math.max(...rows.map((r) => r.z1));
  const place = (x: number, z: number) => (turned ? { x: zMax - z, y: x - xMin } : { x: x - xMin, y: z - zMin });
  // Heights stay clear of rounding: the far side is at exactly 0.
  const up = (w: number) => Math.round(w - wMin) / SCALE;
  const stood = bands.map((b): SlabLike => {
    const rects = b.spans.flatMap((spans, i) =>
      spans.map(([p, q]) => {
        const { z0, z1 } = rows[i]!;
        const [x0, x1] = [Math.round(p), Math.round(q)];
        const box = [place(x0, z0), place(x1, z0), place(x1, z1), place(x0, z1)];
        return box;
      }),
    );
    return { z0: up(b.lo), z1: up(b.hi), paths: union(rects, FillRule.NonZero) };
  });
  const [along, thick] = [(xMax - xMin) / SCALE, (zMax - zMin) / SCALE];
  return { slabs: stood, w: turned ? thick : along, l: turned ? along : thick, h: up(wMax) };
}

export interface ViewLine {
  readonly a: Vec;
  readonly b: Vec;
}

/**
 * The lines to draw for a stood-up part: its outline, and the edges between
 * faces at different depths. Edges end on the outline without splitting it, so
 * the outline stays one shape.
 */
export function viewLines(body: SideBody): ViewLine[] {
  // What is seen from above, top first.
  const seen: { depth: number; paths: Paths64 }[] = [];
  let higher: Paths64 = [];
  for (let i = body.slabs.length - 1; i >= 0; i--) {
    const s = body.slabs[i]!;
    const now = difference(s.paths, higher, FillRule.NonZero);
    if (now.length) seen.push({ depth: i, paths: now });
    higher = union(higher, s.paths, FillRule.NonZero);
  }
  // Every edge runs along X or Y. Cut them all at each other's corners, so shared ones match.
  const pts = [...seen.flatMap((r) => r.paths), ...higher].flat();
  const edges = new Map<string, { depths: Set<number>; from: [number, number]; to: [number, number]; flat: boolean }>();
  for (const { depth, paths } of seen) {
    for (const path of paths) {
      path.forEach((p, i) => {
        const q = path[(i + 1) % path.length]!;
        const flat = p.y === q.y;
        const on = pts.filter((k) => (flat ? k.y === p.y && k.x >= Math.min(p.x, q.x) && k.x <= Math.max(p.x, q.x) : k.x === p.x && k.y >= Math.min(p.y, q.y) && k.y <= Math.max(p.y, q.y)));
        const stops = [...new Set(on.map((k) => (flat ? k.x : k.y)))].sort((m, n) => m - n);
        for (let k = 0; k + 1 < stops.length; k++) {
          const from: [number, number] = flat ? [stops[k]!, p.y] : [p.x, stops[k]!];
          const to: [number, number] = flat ? [stops[k + 1]!, p.y] : [p.x, stops[k + 1]!];
          const key = `${from}|${to}`;
          const e = edges.get(key) ?? { depths: new Set<number>(), from, to, flat };
          e.depths.add(depth);
          edges.set(key, e);
        }
      });
    }
  }
  const mm = (p: readonly number[]): Vec => [p[0]! / SCALE, p[1]! / SCALE];
  const out: ViewLine[] = [];
  // The outline, with points in the middle of a straight run left out.
  for (const path of higher) {
    const n = path.length;
    const bends = path.filter((p, i) => {
      const [a, b] = [path[(i - 1 + n) % n]!, path[(i + 1) % n]!];
      return (p.x - a.x) * (b.y - p.y) !== (p.y - a.y) * (b.x - p.x);
    });
    bends.forEach((p, i) => out.push({ a: mm([p.x, p.y]), b: mm([bends[(i + 1) % bends.length]!.x, bends[(i + 1) % bends.length]!.y]) }));
  }
  // Edges between depths, joined up where they run straight on.
  const inner = [...edges.values()].filter((e) => e.depths.size > 1);
  const crossed = new Map<string, Set<boolean>>();
  for (const e of inner) for (const p of [e.from, e.to]) crossed.set(String(p), (crossed.get(String(p)) ?? new Set()).add(e.flat));
  inner.sort((p, q) => Number(p.flat) - Number(q.flat) || (p.flat ? p.from[1] - q.from[1] || p.from[0] - q.from[0] : p.from[0] - q.from[0] || p.from[1] - q.from[1]));
  let run: { from: [number, number]; to: [number, number]; flat: boolean } | null = null;
  const end = () => run && out.push({ a: mm(run.from), b: mm(run.to) });
  for (const e of inner) {
    if (run && run.flat === e.flat && String(run.to) === String(e.from) && crossed.get(String(e.from))!.size === 1) run.to = e.to;
    else {
      end();
      run = { from: e.from, to: e.to, flat: e.flat };
    }
  }
  end();
  return out;
}
