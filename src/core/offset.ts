// Offset a closed shape outward or inward by a distance, keeping arcs as true
// arcs (no faceting), the way a router bit follows a line.
//
// Each line or arc moves sideways by the distance. Where the moved pieces
// overlap they are trimmed to meet; where they leave a gap the corner is
// rounded (an arc around the old corner) or, for two lines, extended to a
// sharp point. Shapes where the result would fold over itself are refused
// rather than guessed at.

import { add, angleOf, ccwSweep, cross, dist, dot, mul, polar, sub, TAU, type Vec } from './geometry';
import { finishedSketch } from './fillets';
import type { BilldDocument } from './model';
import { signedArea } from './regions';
import type { AddCurves, CurveInput, PointInput } from './sketchCommands';

/** A piece of a path in travel order. Arcs go from angle a0 to a1, counter-clockwise if `ccw`. */
export type Seg =
  | { readonly kind: 'line'; readonly a: Vec; readonly b: Vec }
  | { readonly kind: 'arc'; readonly c: Vec; readonly r: number; readonly a0: number; readonly a1: number; readonly ccw: boolean };

export type Corners = 'round' | 'sharp';

const EPS = 1e-7;

const segStart = (s: Seg): Vec => (s.kind === 'line' ? s.a : polar(s.c, s.r, s.a0));
const segEnd = (s: Seg): Vec => (s.kind === 'line' ? s.b : polar(s.c, s.r, s.a1));
const unit = (v: Vec): Vec => mul(v, 1 / Math.hypot(v[0], v[1]));

function tangentAt(s: Seg, atEnd: boolean): Vec {
  if (s.kind === 'line') return unit(sub(s.b, s.a));
  const a = atEnd ? s.a1 : s.a0;
  return s.ccw ? [-Math.sin(a), Math.cos(a)] : [Math.sin(a), -Math.cos(a)];
}

/** Sweep of an arc piece in its own travel direction. */
const sweepOf = (s: Extract<Seg, { kind: 'arc' }>): number => (s.ccw ? ccwSweep(s.a0, s.a1) : ccwSweep(s.a1, s.a0));

/** Points along a piece, for checks. */
function segPoints(s: Seg, n = 24): Vec[] {
  if (s.kind === 'line') return [s.a, s.b];
  const sw = sweepOf(s) * (s.ccw ? 1 : -1);
  const out: Vec[] = [];
  for (let i = 0; i <= n; i++) out.push(polar(s.c, s.r, s.a0 + (sw * i) / n));
  return out;
}

/** Move a piece sideways: positive `d` is to the right of the direction of travel. */
function shift(s: Seg, d: number): Seg | null {
  if (s.kind === 'line') {
    const t = unit(sub(s.b, s.a));
    const n: Vec = [t[1], -t[0]];
    return { kind: 'line', a: add(s.a, mul(n, d)), b: add(s.b, mul(n, d)) };
  }
  // Travelling counter-clockwise the centre is on the left, so right is outward.
  const r = s.ccw ? s.r + d : s.r - d;
  if (r <= EPS) return null;
  return { ...s, r };
}

/** Where the full line or circle of two pieces cross, nearest to `near`. */
function meet(p: Seg, q: Seg, near: Vec): Vec | null {
  const hits: Vec[] = [];
  if (p.kind === 'line' && q.kind === 'line') {
    const d1 = sub(p.b, p.a);
    const d2 = sub(q.b, q.a);
    const den = cross(d1, d2);
    if (Math.abs(den) < 1e-12) return null;
    const t = cross(sub(q.a, p.a), d2) / den;
    return add(p.a, mul(d1, t));
  }
  if (p.kind === 'line' || q.kind === 'line') {
    const line = (p.kind === 'line' ? p : q) as Extract<Seg, { kind: 'line' }>;
    const arc = (p.kind === 'arc' ? p : q) as Extract<Seg, { kind: 'arc' }>;
    const d = unit(sub(line.b, line.a));
    const f = sub(line.a, arc.c);
    const b = dot(f, d);
    const disc = b * b - (dot(f, f) - arc.r * arc.r);
    if (disc < -1e-9) return null;
    const s = Math.sqrt(Math.max(0, disc));
    hits.push(add(line.a, mul(d, -b + s)), add(line.a, mul(d, -b - s)));
  } else if (p.kind === 'arc' && q.kind === 'arc') {
    const d = dist(p.c, q.c);
    if (d < 1e-12) return null;
    const a = (p.r * p.r - q.r * q.r + d * d) / (2 * d);
    const h2 = p.r * p.r - a * a;
    if (h2 < -1e-9) return null;
    const h = Math.sqrt(Math.max(0, h2));
    const u = unit(sub(q.c, p.c));
    const m = add(p.c, mul(u, a));
    hits.push(add(m, mul([-u[1], u[0]], h)), add(m, mul([u[1], -u[0]], h)));
  }
  if (hits.length === 0) return null;
  return hits.reduce((x, y) => (dist(y, near) < dist(x, near) ? y : x));
}

/** The same piece, cut to run from `from` to `to`. */
function trimmed(s: Seg, from: Vec, to: Vec): Seg {
  if (s.kind === 'line') return { kind: 'line', a: from, b: to };
  return { ...s, a0: angleOf(s.c, from), a1: angleOf(s.c, to) };
}

/**
 * Offset a closed counter-clockwise path. `d` > 0 goes outward, < 0 inward.
 * Returns the new path, or an error message.
 */
export function offsetPath(path: readonly Seg[], d: number, corners: Corners): Seg[] | string {
  if (!(Math.abs(d) > EPS)) return 'Distance must not be zero';
  const n = path.length;
  const moved: Seg[] = [];
  for (const s of path) {
    const m = shift(s, d);
    if (!m) return 'Offset is too big for this shape';
    moved.push(m);
  }

  // Work out each corner: where piece i ends and piece i+1 starts.
  const startOf: Vec[] = moved.map(segStart);
  const endOf: Vec[] = moved.map(segEnd);
  const fillers: (Seg | null)[] = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const corner = segEnd(path[i]!);
    const e = endOf[i]!;
    const f = startOf[j]!;
    if (dist(e, f) < 1e-9) continue; // smooth join
    const turn = cross(tangentAt(path[i]!, true), tangentAt(path[j]!, false));
    const gap = turn * Math.sign(d) > 0;
    if (gap) {
      const p = moved[i]!;
      const q = moved[j]!;
      if (corners === 'sharp' && p.kind === 'line' && q.kind === 'line') {
        const x = meet(p, q, corner);
        if (x) {
          endOf[i] = x;
          startOf[j] = x;
          continue;
        }
      }
      fillers[i] = { kind: 'arc', c: corner, r: Math.abs(d), a0: angleOf(corner, e), a1: angleOf(corner, f), ccw: turn > 0 };
    } else {
      const x = meet(moved[i]!, moved[j]!, corner);
      if (!x) return 'Offset is too big for this shape';
      endOf[i] = x;
      startOf[j] = x;
    }
  }

  const out: Seg[] = [];
  for (let i = 0; i < n; i++) {
    const s = trimmed(moved[i]!, startOf[i]!, endOf[i]!);
    // A trimmed piece must still run the same way, and not past its own end.
    if (s.kind === 'line') {
      const was = sub(segEnd(moved[i]!), segStart(moved[i]!));
      if (dist(s.a, s.b) < 1e-6 || dot(sub(s.b, s.a), was) <= 0) return 'Offset is too big for this shape';
    } else {
      const orig = moved[i] as Extract<Seg, { kind: 'arc' }>;
      const full = Math.abs(sweepOf(orig) - TAU) < 1e-9 && dist(segStart(orig), segEnd(orig)) < 1e-9;
      if (!full && sweepOf(s) > sweepOf(orig) + 1e-9) return 'Offset is too big for this shape';
      if (dist(segStart(s), segEnd(s)) < 1e-6) return 'Offset is too big for this shape';
    }
    out.push(s);
    if (fillers[i]) out.push(fillers[i]!);
  }

  // Final check: the outline must not cross itself and must still wind the same way.
  const poly: Vec[] = [];
  for (const s of out) poly.push(...segPoints(s).slice(0, -1));
  if (signedArea(poly) <= 0 || selfCrosses(poly)) return 'Offset is too big for this shape';
  return out;
}

function selfCrosses(poly: readonly Vec[]): boolean {
  const n = poly.length;
  const hit = (a: Vec, b: Vec, c: Vec, e: Vec) => {
    const d1 = cross(sub(b, a), sub(c, a));
    const d2 = cross(sub(b, a), sub(e, a));
    const d3 = cross(sub(e, c), sub(a, c));
    const d4 = cross(sub(e, c), sub(b, c));
    return d1 * d2 < 0 && d3 * d4 < 0;
  };
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (hit(poly[i]!, poly[(i + 1) % n]!, poly[j]!, poly[(j + 1) % n]!)) return true;
    }
  }
  return false;
}

/**
 * The closed path through some curves, counter-clockwise, or null if they
 * don't make exactly one closed loop. Rounded corners between them come along.
 */
export function closedPath(doc: BilldDocument, picked: readonly string[]): Seg[] | null {
  const { sketch, corners, usedUp } = finishedSketch(doc);
  const own = new Set(picked);
  const curveIds = picked.filter((id) => !usedUp.has(id));
  for (const [id, c] of corners) if (c.joins.every((j) => own.has(j) || usedUp.has(j))) curveIds.push(id);
  const at = (id: string): Vec => [sketch.points[id]!.x, sketch.points[id]!.y];
  const curves = curveIds.map((id) => sketch.curves[id]);
  if (curves.length === 0 || curves.some((c) => !c || c.kind === 'circle' || c.kind === 'bezier')) return null;
  const left = new Set(curveIds);
  const first = curves[0]!;
  const ends = (c: NonNullable<(typeof curves)[number]>): [string, string] =>
    c.kind === 'line' ? [c.a, c.b] : c.kind === 'arc' ? [c.start, c.end] : ['', ''];
  const toSeg = (id: string, forward: boolean): Seg => {
    const c = sketch.curves[id]!;
    if (c.kind === 'line') return forward ? { kind: 'line', a: at(c.a), b: at(c.b) } : { kind: 'line', a: at(c.b), b: at(c.a) };
    if (c.kind !== 'arc') throw new Error('circle');
    const ctr = at(c.center);
    const r = dist(ctr, at(c.start));
    const s = angleOf(ctr, at(c.start));
    const e = angleOf(ctr, at(c.end));
    return forward ? { kind: 'arc', c: ctr, r, a0: s, a1: e, ccw: true } : { kind: 'arc', c: ctr, r, a0: e, a1: s, ccw: false };
  };
  const [startPt, firstEnd] = ends(first);
  const path: Seg[] = [toSeg(first.id, true)];
  left.delete(first.id);
  let here = firstEnd;
  while (left.size > 0) {
    let next: string | null = null;
    let forward = true;
    for (const id of left) {
      const [a, b] = ends(sketch.curves[id]!);
      if (a === here || b === here) {
        next = id;
        forward = a === here;
        break;
      }
    }
    if (!next) return null;
    path.push(toSeg(next, forward));
    left.delete(next);
    const [a, b] = ends(sketch.curves[next]!);
    here = forward ? b : a;
  }
  if (here !== startPt) return null;
  // Make it counter-clockwise.
  const poly: Vec[] = [];
  for (const s of path) poly.push(...segPoints(s).slice(0, -1));
  if (signedArea(poly) < 0) return reversePath(path);
  return path;
}

export function reversePath(path: readonly Seg[]): Seg[] {
  return [...path].reverse().map((s) => (s.kind === 'line' ? { kind: 'line', a: s.b, b: s.a } : { ...s, a0: s.a1, a1: s.a0, ccw: !s.ccw }));
}

/** The new curves for an offset path, joined end to end, as one command. */
export function pathCommand(path: readonly Seg[]): AddCurves {
  const points: PointInput[] = [];
  const curves: CurveInput[] = [];
  const vertex: number[] = path.map((s) => {
    const p = segStart(s);
    points.push({ x: p[0], y: p[1] });
    return points.length - 1;
  });
  path.forEach((s, i) => {
    const a = vertex[i]!;
    const b = vertex[(i + 1) % path.length]!;
    if (s.kind === 'line') {
      curves.push({ kind: 'line', a, b });
      return;
    }
    points.push({ x: s.c[0], y: s.c[1] });
    const c = points.length - 1;
    // Arc ends must sit exactly on their circle.
    for (const k of [a, b]) {
      const p = points[k] as { x: number; y: number };
      const q = polar(s.c, s.r, angleOf(s.c, [p.x, p.y]));
      points[k] = { x: q[0], y: q[1] };
    }
    // Stored arcs always run counter-clockwise.
    curves.push(s.ccw ? { kind: 'arc', center: c, start: a, end: b } : { kind: 'arc', center: c, start: b, end: a });
  });
  return { type: 'addCurves', points, curves };
}


/** Join several addCurves commands into one, so the whole offset is one undo step. */
export function mergeAdds(cmds: readonly AddCurves[]): AddCurves {
  const points: PointInput[] = [];
  const curves: CurveInput[] = [];
  for (const c of cmds) {
    const base = points.length;
    points.push(...c.points);
    for (const cv of c.curves) {
      if (cv.kind === 'line') curves.push({ kind: 'line', a: cv.a + base, b: cv.b + base });
      else if (cv.kind === 'arc') curves.push({ kind: 'arc', center: cv.center + base, start: cv.start + base, end: cv.end + base });
      else if (cv.kind === 'circle') curves.push({ kind: 'circle', center: cv.center + base, r: cv.r });
      else curves.push({ kind: 'bezier', a: cv.a + base, c1: cv.c1 + base, c2: cv.c2 + base, b: cv.b + base });
    }
  }
  return { type: 'addCurves', points, curves };
}

/**
 * Offset every closed shape among the selected curves. Circles stay circles
 * around the same centre. `d` > 0 is outward.
 */
export function offsetSelection(doc: BilldDocument, curveIds: readonly string[], loops: readonly { curveIds: readonly string[] }[], d: number, corners: Corners): AddCurves | string {
  const want = new Set(curveIds);
  const covered = new Set<string>();
  const parts: AddCurves[] = [];
  for (const id of want) {
    const c = doc.sketch.curves[id];
    if (c?.kind !== 'circle') continue;
    const r = c.r + d;
    if (r <= 1e-6) return 'Offset is too big for this shape';
    parts.push({ type: 'addCurves', points: [{ id: c.center }], curves: [{ kind: 'circle', center: 0, r }] });
    covered.add(id);
  }
  for (const loop of loops) {
    if (loop.curveIds.length === 1 && doc.sketch.curves[loop.curveIds[0]!]?.kind === 'circle') continue;
    if (!loop.curveIds.every((id) => want.has(id)) || loop.curveIds.some((id) => covered.has(id))) continue;
    if (loop.curveIds.some((id) => doc.sketch.curves[id]?.kind === 'bezier')) return 'Offset of curves comes later; lines and arcs only for now';
    const path = closedPath(doc, loop.curveIds);
    if (!path) continue;
    const out = offsetPath(path, d, corners);
    if (typeof out === 'string') return out;
    parts.push(pathCommand(out));
    for (const id of loop.curveIds) covered.add(id);
  }
  if (parts.length === 0 || covered.size < want.size) return 'Offset needs closed shapes';
  return mergeAdds(parts);
}
