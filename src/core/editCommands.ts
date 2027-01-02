// Commands that change existing sketch geometry: move/rotate/scale/mirror a
// selection, and drag individual points (node editing).

import { angleOf, dist, mul, add, sub, polar, type Vec } from './geometry';
import { curvePointIds, findLayer, type ArcCurve, type BilldDocument, type SketchCurve, type SketchPoint } from './model';
import { MIN_LENGTH } from './sketchCommands';

/**
 * x' = a·x + b·y + e,  y' = c·x + d·y + f.
 * Moves, turns, even scaling and mirroring work on everything. Stretching one
 * way more than the other only works on lines and curves, so circles stay circles.
 */
export type Affine = readonly [a: number, b: number, c: number, d: number, e: number, f: number];

export interface TransformCurves {
  readonly type: 'transformCurves';
  readonly ids: readonly string[];
  readonly m: Affine;
}

export interface MovePoints {
  readonly type: 'movePoints';
  readonly moves: readonly { readonly id: string; readonly x: number; readonly y: number }[];
}

type Result = { ok: true; doc: BilldDocument } | { ok: false; error: string };

export const translate = (dx: number, dy: number): Affine => [1, 0, 0, 1, dx, dy];

/** Turn by `deg` degrees counter-clockwise about `c`. */
export function rotateAbout(c: Vec, deg: number): Affine {
  const t = (deg * Math.PI) / 180;
  // Exact values for quarter turns so 90° turns don't leave 1e-17 crumbs.
  const q = Math.round(deg / 90);
  const exact = Math.abs(deg - q * 90) < 1e-12;
  const cos = exact ? [1, 0, -1, 0][((q % 4) + 4) % 4]! : Math.cos(t);
  const sin = exact ? [0, 1, 0, -1][((q % 4) + 4) % 4]! : Math.sin(t);
  return [cos, -sin, sin, cos, c[0] - cos * c[0] + sin * c[1], c[1] - sin * c[0] - cos * c[1]];
}

/** Scale evenly by `k` about `c`. */
export function scaleAbout(c: Vec, k: number): Affine {
  return [k, 0, 0, k, c[0] * (1 - k), c[1] * (1 - k)];
}

/** Stretch by `kx` across and `ky` up, about `c`. Lines and curves only, unless kx = ky. */
export function stretchAbout(c: Vec, kx: number, ky: number): Affine {
  return [kx, 0, 0, ky, c[0] * (1 - kx), c[1] * (1 - ky)];
}

/** Mirror across the vertical (`'x'`: flips left-right) or horizontal (`'y'`) line through `c`. */
export function mirrorAbout(c: Vec, axis: 'x' | 'y'): Affine {
  return axis === 'x' ? [-1, 0, 0, 1, 2 * c[0], 0] : [1, 0, 0, -1, 0, 2 * c[1]];
}

export const apply = (m: Affine, p: Vec): Vec => [m[0] * p[0] + m[1] * p[1] + m[4], m[2] * p[0] + m[3] * p[1] + m[5]];

/** What a transform does: `even` is false when it stretches one way more than another. */
function checkTransform(m: Affine): { scale: number; mirror: boolean; even: boolean } | string {
  if (!m.every(Number.isFinite)) return 'Not a number';
  const [a, b, c, d] = m;
  const sx = Math.hypot(a, c);
  const sy = Math.hypot(b, d);
  const det = a * d - b * c;
  if (sx < 1e-9 || sy < 1e-9 || Math.abs(det) < 1e-12) return 'Scale is zero';
  const even = Math.abs(sx - sy) <= 1e-9 * Math.max(1, sx) && Math.abs(a * b + c * d) <= 1e-9 * Math.max(1, sx * sx);
  return { scale: sx, mirror: det < 0, even };
}

function lockedLayerOf(doc: BilldDocument, curves: Iterable<SketchCurve>): string | null {
  for (const c of curves) {
    const l = findLayer(doc, c.layerId);
    if (l?.locked) return `${l.name} is locked`;
  }
  return null;
}

/**
 * Shared points the picked curves let go of when they move, and the other
 * curves that stay behind there. Things are only joined end to end: a circle
 * on the same centre as another, or two whole shapes that meet at a corner,
 * move by themselves. A line that ends on a picked one still stretches along.
 */
export function lettingGo(doc: BilldDocument, ids: readonly string[]): Map<string, readonly SketchCurve[]> {
  const picked = new Set(ids);
  const shared = new Set(ids.flatMap((id) => (doc.sketch.curves[id] ? curvePointIds(doc.sketch.curves[id]!) : [])));
  const at = new Map<string, { mine: number; ends: SketchCurve[]; centers: SketchCurve[] }>();
  for (const c of Object.values(doc.sketch.curves)) {
    for (const p of curvePointIds(c)) {
      if (!shared.has(p)) continue;
      const u = at.get(p) ?? { mine: 0, ends: [], centers: [] };
      at.set(p, u);
      const center = (c.kind === 'circle' || c.kind === 'arc') && c.center === p;
      if (picked.has(c.id)) u.mine += center ? 0 : 1;
      else (center ? u.centers : u.ends).push(c);
    }
  }
  const out = new Map<string, readonly SketchCurve[]>();
  for (const [p, { mine, ends, centers }] of at) {
    const stay = mine === 0 || (mine > 1 && ends.length > 1) ? [...centers, ...ends] : centers;
    if (stay.length) out.set(p, stay);
  }
  return out;
}

/** The same drawing, with a point of their own for curves about to move away from others (see lettingGo). */
export function letGo(doc: BilldDocument, cmd: TransformCurves): BilldDocument {
  const points: Record<string, SketchPoint> = { ...doc.sketch.points };
  const curves: Record<string, SketchCurve> = { ...doc.sketch.curves };
  let nextId = doc.nextId;
  for (const [id, stay] of lettingGo(doc, cmd.ids)) {
    const p = points[id]!;
    // What doesn't move, like the centre of a circle being sized, can stay shared.
    if (!(dist(apply(cmd.m, [p.x, p.y]), [p.x, p.y]) > 1e-9)) continue;
    const staying = new Set(stay.map((c) => c.id));
    const moving = cmd.ids.map((c) => curves[c]).filter((c): c is SketchCurve => !!c && curvePointIds(c).includes(id));
    const endsHere = (c: SketchCurve) => !((c.kind === 'circle' || c.kind === 'arc') && c.center === id);
    const users = Object.values(curves).filter((c) => curvePointIds(c).includes(id));
    // The point's name stays with the ends that meet there: corners and dimensions know it by that. Else with what doesn't move.
    const ends = moving.some(endsHere) && !stay.some(endsHere);
    const to = `P${nextId++}`;
    points[to] = { id: to, x: p.x, y: p.y };
    for (const c of users) if (staying.has(c.id) === ends) curves[c.id] = withPoint(c, id, to);
  }
  return nextId === doc.nextId ? doc : { ...doc, sketch: { points, curves }, nextId };
}

function withPoint(c: SketchCurve, from: string, to: string): SketchCurve {
  const p = (id: string) => (id === from ? to : id);
  switch (c.kind) {
    case 'line':
      return { ...c, a: p(c.a), b: p(c.b) };
    case 'circle':
      return { ...c, center: p(c.center) };
    case 'arc':
      return { ...c, center: p(c.center), start: p(c.start), end: p(c.end) };
    case 'bezier':
      return { ...c, a: p(c.a), b: p(c.b), c1: p(c.c1), c2: p(c.c2) };
  }
}

export function transformCurves(doc: BilldDocument, cmd: TransformCurves): Result {
  const sim = checkTransform(cmd.m);
  if (typeof sim === 'string') return { ok: false, error: sim };
  const picked = cmd.ids.map((id) => doc.sketch.curves[id]);
  if (picked.length === 0 || picked.some((c) => !c)) return { ok: false, error: 'Nothing to change' };
  const sel = picked as SketchCurve[];
  if (!sim.even && sel.some((c) => c.kind === 'circle' || c.kind === 'arc')) return { ok: false, error: 'Circles and arcs can only be scaled evenly' };
  const locked = lockedLayerOf(doc, sel);
  if (locked) return { ok: false, error: locked };

  // Every point the selection uses moves. Unselected curves that share a point stretch to follow.
  const pointIds = new Set(sel.flatMap(curvePointIds));
  const points: Record<string, SketchPoint> = { ...doc.sketch.points };
  for (const id of pointIds) {
    const p = points[id]!;
    const [x, y] = apply(cmd.m, [p.x, p.y]);
    points[id] = { id, x, y };
  }
  const selected = new Set(cmd.ids);
  const curves: Record<string, SketchCurve> = {};
  for (const c of Object.values(doc.sketch.curves)) {
    if (!selected.has(c.id)) curves[c.id] = c;
    else if (c.kind === 'circle') curves[c.id] = { ...c, r: c.r * sim.scale };
    // A mirror turns a counter-clockwise arc clockwise; swap its ends to keep the rule.
    else if (c.kind === 'arc' && sim.mirror) curves[c.id] = { ...c, start: c.end, end: c.start };
    else curves[c.id] = c;
  }
  return finish(doc, points, curves);
}

export function movePoints(doc: BilldDocument, cmd: MovePoints): Result {
  if (cmd.moves.length === 0) return { ok: false, error: 'Nothing to move' };
  const points: Record<string, SketchPoint> = { ...doc.sketch.points };
  const moved = new Set<string>();
  for (const m of cmd.moves) {
    if (!points[m.id]) return { ok: false, error: `No point ${m.id}` };
    if (!Number.isFinite(m.x) || !Number.isFinite(m.y)) return { ok: false, error: 'Point is not a number' };
    points[m.id] = { id: m.id, x: m.x, y: m.y };
    moved.add(m.id);
  }
  const touched = Object.values(doc.sketch.curves).filter((c) => curvePointIds(c).some((id) => moved.has(id)));
  const locked = lockedLayerOf(doc, touched);
  if (locked) return { ok: false, error: locked };

  // Keep every arc touched by the move a true arc.
  const at = (id: string): Vec => [points[id]!.x, points[id]!.y];
  const set = (id: string, p: Vec) => (points[id] = { id, x: p[0], y: p[1] });
  // A curve's handle travels with its end, so the curve keeps its shape there.
  for (const c of touched) {
    if (c.kind !== 'bezier') continue;
    for (const [end, handle] of [[c.a, c.c1], [c.b, c.c2]] as const) {
      if (!moved.has(end) || moved.has(handle)) continue;
      const d = sub(at(end), [doc.sketch.points[end]!.x, doc.sketch.points[end]!.y]);
      const h = doc.sketch.points[handle]!;
      set(handle, add([h.x, h.y], d));
    }
  }
  for (const c of touched) {
    if (c.kind !== 'arc') continue;
    const old = (id: string): Vec => [doc.sketch.points[id]!.x, doc.sketch.points[id]!.y];
    if (moved.has(c.center) && !moved.has(c.start) && !moved.has(c.end)) {
      // Dragging the centre carries the whole arc with it.
      const d = sub(at(c.center), old(c.center));
      set(c.start, add(old(c.start), d));
      set(c.end, add(old(c.end), d));
    } else if (moved.has(c.start) || moved.has(c.end)) {
      set(c.center, refitCenter(c, old, at));
    }
  }
  return finish(doc, points, doc.sketch.curves);
}

/**
 * New centre for an arc whose ends moved: keep the radius if the ends still
 * fit, on the same side of the chord as before; otherwise a half circle.
 */
function refitCenter(c: ArcCurve, old: (id: string) => Vec, now: (id: string) => Vec): Vec {
  const r = dist(old(c.center), old(c.start));
  const s = now(c.start);
  const e = now(c.end);
  const chord = dist(s, e);
  const mid = mul(add(s, e), 0.5);
  if (chord < MIN_LENGTH) return now(c.center);
  // Which side was the centre on, and was the arc the short or long way round?
  const oldS = old(c.start);
  const oldE = old(c.end);
  const oldChord = sub(oldE, oldS);
  const side = Math.sign(oldChord[0] * (old(c.center)[1] - oldS[1]) - oldChord[1] * (old(c.center)[0] - oldS[0])) || 1;
  const h = Math.sqrt(Math.max(0, r * r - (chord / 2) ** 2));
  const u = mul(sub(e, s), 1 / chord);
  const left: Vec = [-u[1], u[0]];
  return add(mid, mul(left, side * h));
}

function finish(doc: BilldDocument, points: Record<string, SketchPoint>, curves: Readonly<Record<string, SketchCurve>>): Result {
  // Refuse anything that collapses a curve, and make arc ends sit exactly on their circle.
  const fixed: Record<string, SketchPoint> = points;
  for (const c of Object.values(curves)) {
    const at = (id: string): Vec => [fixed[id]!.x, fixed[id]!.y];
    if (c.kind === 'line' && dist(at(c.a), at(c.b)) < MIN_LENGTH) return { ok: false, error: 'A line would have no length' };
    if (c.kind === 'circle' && c.r < MIN_LENGTH) return { ok: false, error: 'A circle would have no size' };
    if (c.kind === 'arc') {
      const r = dist(at(c.center), at(c.start));
      if (r < MIN_LENGTH || dist(at(c.start), at(c.end)) < MIN_LENGTH) return { ok: false, error: 'An arc would have no size' };
      const re = dist(at(c.center), at(c.end));
      if (Math.abs(re - r) > 1e-6 * Math.max(1, r)) {
        // The end is shared with another arc that moved differently; place it on this circle.
        const p = polar(at(c.center), r, angleOf(at(c.center), at(c.end)));
        if (dist(p, at(c.end)) > 1e-3) return { ok: false, error: 'An arc can’t follow that move' };
        fixed[c.end] = { id: c.end, x: p[0], y: p[1] };
      }
    }
  }
  // A point shared by two arcs can only be fixed for one of them; check all again.
  for (const c of Object.values(curves)) {
    if (c.kind !== 'arc') continue;
    const at = (id: string): Vec => [fixed[id]!.x, fixed[id]!.y];
    const r = dist(at(c.center), at(c.start));
    if (Math.abs(dist(at(c.center), at(c.end)) - r) > 1e-6 * Math.max(1, r)) return { ok: false, error: 'An arc can’t follow that move' };
  }
  return { ok: true, doc: { ...doc, sketch: { points: fixed, curves } } };
}
