// Read-only questions about nodes: the points where curves start, end and meet.
// Used to edit shapes point by point and to find what keeps a shape from closing.

import { add, angleOnArc, angleOf, bezierAt, ccwSweep, dist, dot, len, lerp, mul, polar, sub, TAU, type Vec } from './geometry';
import { curveEnds, type BezierCurve, type BilldDocument, type Sketch, type SketchCurve } from './model';
import { pickableCurves, resolveCurve, type ResolvedCurve } from './sketchQuery';

const vec = (s: Sketch, id: string): Vec => [s.points[id]!.x, s.points[id]!.y];

/** The curves that start or end at each point. A curve that closes on itself is listed twice. */
export function curvesAtPoints(sketch: Sketch): Map<string, SketchCurve[]> {
  const out = new Map<string, SketchCurve[]>();
  for (const c of Object.values(sketch.curves)) {
    for (const id of curveEnds(c) ?? []) {
      const list = out.get(id);
      if (list) list.push(c);
      else out.set(id, [c]);
    }
  }
  return out;
}

/** Everything joined end to end with these curves, themselves included. */
export function chainsOf(doc: BilldDocument, ids: Iterable<string>): Set<string> {
  const ok = new Set(pickableCurves(doc).map((c) => c.id));
  const at = curvesAtPoints(doc.sketch);
  const out = new Set<string>();
  const todo = [...ids];
  while (todo.length) {
    const c = doc.sketch.curves[todo.pop()!];
    if (!c || out.has(c.id) || !ok.has(c.id)) continue;
    out.add(c.id);
    for (const p of curveEnds(c) ?? []) for (const n of at.get(p) ?? []) if (!out.has(n.id)) todo.push(n.id);
  }
  return out;
}

export interface OpenEnd {
  readonly pointId: string;
  readonly curveId: string;
  readonly p: Vec;
}

/** Ends of these curves that nothing else is joined to: where a shape isn't closed. */
export function openEnds(doc: BilldDocument, ids: Iterable<string>): OpenEnd[] {
  const at = curvesAtPoints(doc.sketch);
  const out: OpenEnd[] = [];
  for (const id of new Set(ids)) {
    const c = doc.sketch.curves[id];
    for (const p of (c && curveEnds(c)) ?? []) if (at.get(p)!.length === 1) out.push({ pointId: p, curveId: id, p: vec(doc.sketch, p) });
  }
  return out;
}

/** How many separate chains among these curves have an open end. */
export function openShapeCount(doc: BilldDocument, ids: Iterable<string>): number {
  const at = curvesAtPoints(doc.sketch);
  const seen = new Set<string>();
  let n = 0;
  for (const e of openEnds(doc, ids)) {
    if (seen.has(e.curveId)) continue;
    n++;
    const todo = [e.curveId];
    while (todo.length) {
      const id = todo.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const p of curveEnds(doc.sketch.curves[id]!) ?? []) for (const c of at.get(p) ?? []) todo.push(c.id);
    }
  }
  return n;
}

export interface GapPlan {
  /** Ends to bring together, closest first. */
  readonly pairs: readonly { readonly a: OpenEnd; readonly b: OpenEnd; readonly gap: number }[];
  /** Ends left open. */
  readonly left: readonly OpenEnd[];
  /** The gap that would have to be allowed to close one more, or null. */
  readonly next: number | null;
}

/** Which open ends to join, taking the closest pairs first, up to `gap` mm apart. */
export function planGaps(doc: BilldDocument, ids: Iterable<string>, gap: number): GapPlan {
  const ends = openEnds(doc, ids);
  // The two ends of one straight line can't meet.
  const canJoin = (a: OpenEnd, b: OpenEnd) => a.curveId !== b.curveId || doc.sketch.curves[a.curveId]?.kind !== 'line';
  const near: { a: OpenEnd; b: OpenEnd; gap: number }[] = [];
  const sorted = [...ends].sort((a, b) => a.p[0] - b.p[0]);
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length && sorted[j]!.p[0] - sorted[i]!.p[0] <= gap; j++) {
      const d = dist(sorted[i]!.p, sorted[j]!.p);
      if (d <= gap && canJoin(sorted[i]!, sorted[j]!)) near.push({ a: sorted[i]!, b: sorted[j]!, gap: d });
    }
  }
  near.sort((x, y) => x.gap - y.gap);
  const used = new Set<string>();
  const pairs = near.filter(({ a, b }) => {
    if (used.has(a.pointId) || used.has(b.pointId)) return false;
    used.add(a.pointId).add(b.pointId);
    return true;
  });
  const left = ends.filter((e) => !used.has(e.pointId));
  let next = Infinity;
  for (let i = 0; i < left.length; i++) for (let j = i + 1; j < left.length; j++) if (canJoin(left[i]!, left[j]!)) next = Math.min(next, dist(left[i]!.p, left[j]!.p));
  return { pairs, left, next: Number.isFinite(next) ? next : null };
}

/** The handle of `c` that shapes it at end `pointId`. */
export const handleAt = (c: BezierCurve, pointId: string): string => (c.a === pointId ? c.c1 : c.c2);

/** Two directions count as one straight line through the node within about a degree. */
const STRAIGHT = Math.cos(Math.PI / 180);

const unit = (v: Vec): Vec | null => (len(v) < 1e-9 ? null : mul(v, 1 / len(v)));

/** The way a curve leaves its end `pointId`, as a unit vector. */
export function leaving(sketch: Sketch, c: SketchCurve, pointId: string): Vec | null {
  const r = resolveCurve(sketch, c);
  if (r.kind === 'circle' || c.kind === 'circle') return null;
  if (r.kind === 'arc' && c.kind === 'arc') {
    const atStart = c.start === pointId;
    const out = unit(sub(atStart ? r.start : r.end, r.center));
    return out && (atStart ? [-out[1], out[0]] : [out[1], -out[0]]);
  }
  if (r.kind === 'line' && c.kind === 'line') return unit(c.a === pointId ? sub(r.b, r.a) : sub(r.a, r.b));
  if (r.kind !== 'bezier' || c.kind !== 'bezier') return null;
  const pts = c.a === pointId ? [r.a, r.c1, r.c2, r.b] : [r.b, r.c2, r.c1, r.a];
  for (const p of pts.slice(1)) {
    const u = unit(sub(p, pts[0]!));
    if (u) return u;
  }
  return null;
}

/** Does the outline run straight through this node, without a corner? */
export function isSmooth(sketch: Sketch, at: readonly SketchCurve[], pointId: string): boolean {
  if (at.length !== 2) return false;
  const [c, d] = at as [SketchCurve, SketchCurve];
  if (c === d) return c.kind === 'bezier' && smoothPair(sketch, c.c1, c.c2, pointId);
  const u = leaving(sketch, c, pointId);
  const v = leaving(sketch, d, pointId);
  return !!u && !!v && dot(u, v) < -STRAIGHT;
}

function smoothPair(sketch: Sketch, h1: string, h2: string, node: string): boolean {
  const u = unit(sub(vec(sketch, h1), vec(sketch, node)));
  const v = unit(sub(vec(sketch, h2), vec(sketch, node)));
  return !!u && !!v && dot(u, v) < -STRAIGHT;
}

/**
 * Point moves for dragging a curve handle to `p`. At a smooth node the handle
 * across from it turns with it and keeps its length; `corner` moves it alone.
 */
export function handleMoves(sketch: Sketch, at: ReadonlyMap<string, SketchCurve[]>, handleId: string, p: Vec, corner: boolean): { id: string; x: number; y: number }[] {
  const moves = [{ id: handleId, x: p[0], y: p[1] }];
  if (corner) return moves;
  for (const c of Object.values(sketch.curves)) {
    if (c.kind !== 'bezier' || (c.c1 !== handleId && c.c2 !== handleId)) continue;
    const node = c.c1 === handleId ? c.a : c.b;
    const around = at.get(node) ?? [];
    if (around.length !== 2) return moves;
    const d = around[0] === c ? around[1]! : around[0]!;
    if (d.kind !== 'bezier') return moves;
    const other = d === c ? (c.c1 === handleId ? c.c2 : c.c1) : handleAt(d, node);
    if (!smoothPair(sketch, handleId, other, node)) return moves;
    const n = vec(sketch, node);
    const u = unit(sub(n, p));
    if (!u) return moves;
    const q = add(n, mul(u, dist(n, vec(sketch, other))));
    return [...moves, { id: other, x: q[0], y: q[1] }];
  }
  return moves;
}

/** How far along a curve (0 to 1) its nearest spot to `p` is. */
export function paramAt(c: ResolvedCurve, p: Vec): number {
  const clamp = (t: number) => Math.max(0, Math.min(1, t));
  if (c.kind === 'line') {
    const d = sub(c.b, c.a);
    return clamp(dot(sub(p, c.a), d) / (dot(d, d) || 1));
  }
  if (c.kind === 'circle') return (ccwSweep(0, angleOf(c.center, p)) / TAU) % 1;
  if (c.kind === 'arc') {
    const a = angleOf(c.center, p);
    if (!angleOnArc(a, c.a0, c.a0 + c.sweep)) return dist(p, c.start) < dist(p, c.end) ? 0 : 1;
    return clamp((ccwSweep(c.a0, a) % TAU) / c.sweep);
  }
  let best = 0;
  let bestD = Infinity;
  const tryT = (t: number) => {
    const d = dist(bezierAt(c.a, c.c1, c.c2, c.b, t), p);
    if (d < bestD) {
      bestD = d;
      best = t;
    }
  };
  for (let i = 0; i <= 64; i++) tryT(i / 64);
  for (let step = 1 / 128; step > 1e-9; step /= 2) for (const t of [best - step, best + step]) if (t >= 0 && t <= 1) tryT(t);
  return best;
}

export function curvePointAt(c: ResolvedCurve, t: number): Vec {
  if (c.kind === 'line') return lerp(c.a, c.b, t);
  if (c.kind === 'bezier') return bezierAt(c.a, c.c1, c.c2, c.b, t);
  if (c.kind === 'arc') return polar(c.center, c.r, c.a0 + c.sweep * t);
  return polar(c.center, c.r, TAU * t);
}
