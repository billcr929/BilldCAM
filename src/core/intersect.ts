// Where sketch curves meet: crossings, touches, and ends that land on another
// curve. Lines, arcs and circles are solved exactly; Béziers are solved to
// far below a micrometre. Areas (areas.ts) and Trim (trim.ts) are built on this.
//
// Every curve is measured by `t`, from 0 at its start to 1 at its end. A circle
// starts at 3 o'clock and runs counter-clockwise, and its t wraps around.

import {
  add,
  angleOf,
  bezierAt,
  cross,
  dist,
  distToSegment,
  dot,
  lerp,
  mul,
  polar,
  sub,
  TAU,
  type Box,
  type Vec,
} from './geometry';
import type { ResolvedCurve } from './sketchQuery';

/** Ends this close to a curve (mm) are on it: one micrometre, the grid the 3D model is built on. */
export const JOIN = 1e-3;
/** Curves that overlap or miss each other by no more than this (mm) touch at one point instead of crossing twice. */
const TOUCH = JOIN / 2;

type Line = Extract<ResolvedCurve, { kind: 'line' }>;
type Round = Extract<ResolvedCurve, { kind: 'arc' | 'circle' }>;
type Bezier = Extract<ResolvedCurve, { kind: 'bezier' }>;

/** One place where curves A and B meet. */
export interface Contact {
  /** Position along A and along B. */
  readonly ta: number;
  readonly tb: number;
  /** Which way B passes A: 1 to A's left, -1 to its right, 0 when they run the same way (a touch). */
  readonly side: -1 | 0 | 1;
}

// ---- Points along a curve ----

export function curvePoint(c: ResolvedCurve, t: number): Vec {
  switch (c.kind) {
    case 'line':
      return lerp(c.a, c.b, t);
    case 'arc':
      return polar(c.center, c.r, c.a0 + c.sweep * t);
    case 'circle':
      return polar(c.center, c.r, TAU * t);
    case 'bezier':
      return bezierAt(c.a, c.c1, c.c2, c.b, t);
  }
}

function bezierVelocity(c: Bezier, t: number): Vec {
  const u = 1 - t;
  return add(add(mul(sub(c.c1, c.a), 3 * u * u), mul(sub(c.c2, c.c1), 6 * u * t)), mul(sub(c.b, c.c2), 3 * t * t));
}

/** Direction of travel at t, length 1. */
export function curveDirection(c: ResolvedCurve, t: number): Vec {
  let v: Vec;
  if (c.kind === 'line') v = sub(c.b, c.a);
  else if (c.kind === 'bezier') {
    v = bezierVelocity(c, t);
    // A handle sitting on its end gives no speed there; look a little way along instead.
    if (Math.hypot(v[0], v[1]) < 1e-9) v = t < 0.5 ? sub(curvePoint(c, t + 1e-4), curvePoint(c, t)) : sub(curvePoint(c, t), curvePoint(c, t - 1e-4));
  } else {
    const a = c.kind === 'arc' ? c.a0 + c.sweep * t : TAU * t;
    return [-Math.sin(a), Math.cos(a)];
  }
  const l = Math.hypot(v[0], v[1]);
  return l > 0 ? mul(v, 1 / l) : [1, 0];
}

/** Length of the curve between two positions, mm (a close estimate for Béziers). */
export function curveSpan(c: ResolvedCurve, t0: number, t1: number): number {
  const d = Math.abs(t1 - t0);
  if (c.kind === 'line') return d * dist(c.a, c.b);
  if (c.kind === 'circle') return d * TAU * c.r;
  if (c.kind === 'arc') return d * c.sweep * c.r;
  let l = 0;
  const n = 8;
  for (let i = 0; i < n; i++) l += dist(curvePoint(c, t0 + ((t1 - t0) * i) / n), curvePoint(c, t0 + ((t1 - t0) * (i + 1)) / n));
  return l;
}

/** The part of a curve from t0 to t1, with the same id. A circle may run past 1 to wrap around. */
export function curvePart(c: ResolvedCurve, t0: number, t1: number): ResolvedCurve {
  const { id, layerId } = c;
  if (c.kind === 'line') return { id, layerId, kind: 'line', a: curvePoint(c, t0), b: curvePoint(c, t1) };
  if (c.kind === 'bezier') {
    // The control points of a part are the curve's blossom at the part's ends.
    const at = (x: number, y: number, z: number): Vec => {
      const q0 = lerp(c.a, c.c1, x);
      const q1 = lerp(c.c1, c.c2, x);
      const q2 = lerp(c.c2, c.b, x);
      return lerp(lerp(q0, q1, y), lerp(q1, q2, y), z);
    };
    return { id, layerId, kind: 'bezier', a: at(t0, t0, t0), c1: at(t0, t0, t1), c2: at(t0, t1, t1), b: at(t1, t1, t1) };
  }
  const from = c.kind === 'arc' ? c.a0 : 0;
  const sweep = c.kind === 'arc' ? c.sweep : TAU;
  return {
    id,
    layerId,
    kind: 'arc',
    center: c.center,
    r: c.r,
    a0: from + sweep * t0,
    sweep: sweep * (t1 - t0),
    start: curvePoint(c, t0),
    end: curvePoint(c, t1),
  };
}

/** Position of a point known to be on the round curve's circle, or null when it is past an arc's ends. */
function roundAt(c: Round, p: Vec): number | null {
  let a = angleOf(c.center, p) - (c.kind === 'arc' ? c.a0 : 0);
  a = ((a % TAU) + TAU) % TAU;
  if (c.kind === 'circle') return a / TAU;
  return a <= c.sweep ? a / c.sweep : null;
}

/** Position on the curve closest to p. */
export function closestPosition(c: ResolvedCurve, p: Vec): number {
  if (c.kind === 'line') {
    const d = sub(c.b, c.a);
    const l2 = dot(d, d);
    return l2 === 0 ? 0 : Math.max(0, Math.min(1, dot(sub(p, c.a), d) / l2));
  }
  if (c.kind !== 'bezier') return roundAt(c, p) ?? (dist(p, c.kind === 'arc' ? c.start : p) <= dist(p, c.kind === 'arc' ? c.end : p) ? 0 : 1);
  const n = 32;
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i <= n; i++) {
    const d = dist(curvePoint(c, i / n), p);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  let lo = Math.max(0, best - 1) / n;
  let hi = Math.min(n, best + 1) / n;
  const off = (t: number) => dot(sub(curvePoint(c, t), p), bezierVelocity(c, t));
  // Closest where the curve runs square to the line from p. Ends count too.
  if (off(lo) >= 0) return lo;
  if (off(hi) <= 0) return hi;
  for (let i = 0; i < 60; i++) {
    const m = (lo + hi) / 2;
    if (off(m) > 0) hi = m;
    else lo = m;
  }
  return (lo + hi) / 2;
}

const isOn = (c: ResolvedCurve, p: Vec, tol: number) => dist(curvePoint(c, closestPosition(c, p)), p) <= tol;

/** A box that holds the curve (exact for lines and circles, a little roomy for the rest). */
export function curveBox(c: ResolvedCurve): Box {
  if (c.kind === 'arc' || c.kind === 'circle') {
    return { minX: c.center[0] - c.r, minY: c.center[1] - c.r, maxX: c.center[0] + c.r, maxY: c.center[1] + c.r };
  }
  return pointsBox(c.kind === 'line' ? [c.a, c.b] : [c.a, c.c1, c.c2, c.b]);
}

export function pointsBox(pts: readonly Vec[]): Box {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of pts) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY };
}

const boxesMeet = (a: Box, b: Box, pad: number) =>
  a.minX <= b.maxX + pad && b.minX <= a.maxX + pad && a.minY <= b.maxY + pad && b.minY <= a.maxY + pad;

/** Every pair of curves close enough to meet, as index pairs with i < j. */
export function closePairs(curves: readonly ResolvedCurve[]): [number, number][] {
  const boxes = curves.map(curveBox);
  const order = curves.map((_, i) => i).sort((i, j) => boxes[i]!.minX - boxes[j]!.minX);
  const out: [number, number][] = [];
  let open: number[] = [];
  for (const i of order) {
    const b = boxes[i]!;
    open = open.filter((j) => boxes[j]!.maxX + JOIN >= b.minX);
    for (const j of open) if (boxesMeet(b, boxes[j]!, JOIN)) out.push(i < j ? [i, j] : [j, i]);
    open.push(i);
  }
  return out;
}

// ---- Where two curves meet ----

type Hit = [ta: number, tb: number];

function lineLine(a: Line, b: Line): Hit[] {
  const da = sub(a.b, a.a);
  const db = sub(b.b, b.a);
  const den = cross(da, db);
  // (Nearly) parallel lines only meet where they overlap, and the ends find that.
  if (Math.abs(den) <= 1e-12 * Math.hypot(...da) * Math.hypot(...db)) return [];
  const f = sub(b.a, a.a);
  return [[cross(f, db) / den, cross(f, da) / den]];
}

function lineRound(a: Line, b: Round): Hit[] {
  const l = dist(a.a, a.b);
  if (l === 0) return [];
  const u = mul(sub(a.b, a.a), 1 / l);
  const along = dot(sub(b.center, a.a), u);
  const foot = add(a.a, mul(u, along));
  const d = dist(foot, b.center);
  if (d > b.r + TOUCH) return [];
  const h = d >= b.r - TOUCH ? 0 : Math.sqrt(b.r * b.r - d * d);
  const out: Hit[] = [];
  for (const s of h === 0 ? [along] : [along - h, along + h]) {
    const tb = roundAt(b, add(a.a, mul(u, s)));
    if (tb !== null) out.push([s / l, tb]);
  }
  return out;
}

function roundRound(a: Round, b: Round): Hit[] {
  const d = dist(a.center, b.center);
  // Same centre: apart, or lying on each other, where only ends matter.
  if (d <= 1e-9 || (d <= TOUCH && Math.abs(a.r - b.r) <= TOUCH)) return [];
  if (d > a.r + b.r + TOUCH || d < Math.abs(a.r - b.r) - TOUCH) return [];
  const u = mul(sub(b.center, a.center), 1 / d);
  const pts: Vec[] = [];
  if (d >= a.r + b.r - TOUCH) pts.push(add(a.center, mul(u, a.r)));
  else if (d <= Math.abs(a.r - b.r) + TOUCH) pts.push(add(a.center, mul(u, a.r > b.r ? a.r : -a.r)));
  else {
    const x = (a.r * a.r - b.r * b.r + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, a.r * a.r - x * x));
    const m = add(a.center, mul(u, x));
    pts.push(add(m, mul([-u[1], u[0]], h)), add(m, mul([u[1], -u[0]], h)));
  }
  const out: Hit[] = [];
  for (const p of pts) {
    const ta = roundAt(a, p);
    const tb = roundAt(b, p);
    if (ta !== null && tb !== null) out.push([ta, tb]);
  }
  return out;
}

const evalPoly = (k: readonly number[], t: number) => k.reduceRight((s, c) => s * t + c, 0);

/**
 * Where a polynomial (lowest power first) is zero between 0 and 1. A turning
 * point within `touch` of zero counts as one zero, not two or none.
 */
export function polyZeros(k: readonly number[], touch: number): number[] {
  if (k.length < 2 || k.every((c) => Math.abs(c) <= touch)) return [];
  const turns = k.length > 2 ? polyZeros(k.slice(1).map((c, i) => c * (i + 1)), 0) : [];
  const stops = [0, ...turns, 1];
  const sign = stops.map((t) => {
    const f = evalPoly(k, t);
    return Math.abs(f) <= touch ? 0 : Math.sign(f);
  });
  const out: number[] = [];
  stops.forEach((t, i) => {
    if (sign[i] === 0) out.push(t);
    const next = stops[i + 1];
    if (next === undefined || sign[i]! * sign[i + 1]! >= 0) return;
    let lo = t;
    let hi = next;
    for (let n = 0; n < 60; n++) {
      const m = (lo + hi) / 2;
      if (Math.sign(evalPoly(k, m)) === sign[i]) lo = m;
      else hi = m;
    }
    out.push((lo + hi) / 2);
  });
  return out;
}

/** The Bézier as powers of t, measured from `o`: a0 + a1·t + a2·t² + a3·t³. */
function powers(c: Bezier, o: Vec): [Vec, Vec, Vec, Vec] {
  const [p0, p1, p2, p3] = [sub(c.a, o), sub(c.c1, o), sub(c.c2, o), sub(c.b, o)];
  return [
    p0,
    mul(sub(p1, p0), 3),
    mul(add(sub(p0, mul(p1, 2)), p2), 3),
    add(sub(p3, p0), mul(sub(p1, p2), 3)),
  ];
}

function bezierLine(a: Bezier, b: Line): Hit[] {
  const l = dist(b.a, b.b);
  if (l === 0) return [];
  const u = mul(sub(b.b, b.a), 1 / l);
  const k = powers(a, b.a).map((v) => cross(u, v));
  return polyZeros(k, TOUCH).map((t): Hit => [t, dot(sub(curvePoint(a, t), b.a), u) / l]);
}

function bezierRound(a: Bezier, b: Round): Hit[] {
  // |B(t) − centre|² − r², a polynomial of degree 6.
  const p = powers(a, b.center);
  const k: number[] = new Array(7).fill(0);
  p.forEach((v, i) => p.forEach((w, j) => (k[i + j]! += dot(v, w))));
  k[0]! -= b.r * b.r;
  const out: Hit[] = [];
  for (const t of polyZeros(k, 2 * b.r * TOUCH)) {
    const tb = roundAt(b, curvePoint(a, t));
    if (tb !== null) out.push([t, tb]);
  }
  return out;
}

/** Limit on the search below, for curves that lie along each other part of the way. */
const MAX_SPLITS = 20000;

function bezierBezier(a: Bezier, b: Bezier): Hit[] {
  // One lying along the other: only the ends matter.
  const along = (x: Bezier, y: Bezier) => [0.2, 0.4, 0.6, 0.8].every((t) => isOn(y, curvePoint(x, t), TOUCH));
  if (along(a, b) || along(b, a)) return [];

  // Halve both curves, keeping halves whose boxes overlap, until they are straight.
  const flat = (c: Bezier) => Math.max(distToSegment(c.c1, c.a, c.b), distToSegment(c.c2, c.a, c.b)) <= 1e-4;
  const part = (c: Bezier, t0: number, t1: number) => curvePart(c, t0, t1) as Bezier;
  const found: Hit[] = [];
  const todo: { x: Bezier; x0: number; x1: number; y: Bezier; y0: number; y1: number }[] = [{ x: a, x0: 0, x1: 1, y: b, y0: 0, y1: 1 }];
  for (let n = 0; todo.length > 0 && n < MAX_SPLITS; n++) {
    const { x, x0, x1, y, y0, y1 } = todo.pop()!;
    if (!boxesMeet(curveBox(x), curveBox(y), TOUCH)) continue;
    const fx = flat(x);
    const fy = flat(y);
    if (fx && fy) {
      const hit = lineLine({ ...x, kind: 'line' }, { ...y, kind: 'line' })[0];
      const inside = hit && hit[0] >= 0 && hit[0] <= 1 && hit[1] >= 0 && hit[1] <= 1;
      if (inside) found.push(settle(a, b, x0 + (x1 - x0) * hit[0], y0 + (y1 - y0) * hit[1]));
      else if (segmentGap(x.a, x.b, y.a, y.b) <= TOUCH) {
        // Close by: a crossing just past the end of these pieces, or a touch if the curves run the same way.
        const t = x0 + (x1 - x0) * closestPosition({ ...x, kind: 'line' }, lerp(y.a, y.b, 0.5));
        const h = settle(a, b, t, closestPosition(b, curvePoint(a, t)));
        const exact = dist(curvePoint(a, h[0]), curvePoint(b, h[1])) <= 1e-9;
        if (exact || Math.abs(cross(curveDirection(a, h[0]), curveDirection(b, h[1]))) <= 0.05) found.push(h);
      }
      continue;
    }
    const xm = (x0 + x1) / 2;
    const ym = (y0 + y1) / 2;
    const xs = fx ? [{ x, x0, x1 }] : [{ x: part(a, x0, xm), x0, x1: xm }, { x: part(a, xm, x1), x0: xm, x1 }];
    const ys = fy ? [{ y, y0, y1 }] : [{ y: part(b, y0, ym), y0, y1: ym }, { y: part(b, ym, y1), y0: ym, y1 }];
    for (const p of xs) for (const q of ys) todo.push({ ...p, ...q });
  }

  // Hits with the curves within a hair of each other all the way between are one touch.
  found.sort((p, q) => p[0] - q[0]);
  const out: Hit[] = [];
  let run: Hit[] = [];
  const close = () => {
    if (run.length === 0) return;
    if (dist(curvePoint(a, run[0]![0]), curvePoint(a, run[run.length - 1]![0])) <= 1e-6) out.push(run[0]!);
    else {
      const t = (run[0]![0] + run[run.length - 1]![0]) / 2;
      out.push([t, closestPosition(b, curvePoint(a, t))]);
    }
    run = [];
  };
  for (const h of found) {
    const last = run[run.length - 1];
    if (last && !(isOn(b, curvePoint(a, (last[0] + h[0]) / 2), TOUCH) && curveSpan(b, last[1], h[1]) <= 2 * curveSpan(a, last[0], h[0]) + JOIN)) close();
    run.push(h);
  }
  close();
  return out;
}

const segmentGap = (a: Vec, b: Vec, c: Vec, d: Vec) =>
  Math.min(distToSegment(a, c, d), distToSegment(b, c, d), distToSegment(c, a, b), distToSegment(d, a, b));

/** Newton's method from a close guess to the exact crossing. */
function settle(a: Bezier, b: Bezier, t: number, s: number): Hit {
  let best: Hit = [t, s];
  let gap = dist(curvePoint(a, t), curvePoint(b, s));
  for (let i = 0; i < 12 && gap > 1e-13; i++) {
    const f = sub(curvePoint(b, s), curvePoint(a, t));
    const va = bezierVelocity(a, t);
    const vb = bezierVelocity(b, s);
    const den = cross(va, vb);
    if (den === 0) break;
    t = Math.max(0, Math.min(1, t + cross(f, vb) / den));
    s = Math.max(0, Math.min(1, s + cross(f, va) / den));
    const g = dist(curvePoint(a, t), curvePoint(b, s));
    if (g < gap) {
      gap = g;
      best = [t, s];
    }
  }
  return best;
}

function rawHits(a: ResolvedCurve, b: ResolvedCurve): Hit[] {
  const flip = (hits: Hit[]) => hits.map(([x, y]): Hit => [y, x]);
  if (a.kind === 'line') {
    if (b.kind === 'line') return lineLine(a, b);
    return b.kind === 'bezier' ? flip(bezierLine(b, a)) : lineRound(a, b);
  }
  if (a.kind === 'bezier') {
    if (b.kind === 'line') return bezierLine(a, b);
    return b.kind === 'bezier' ? bezierBezier(a, b) : bezierRound(a, b);
  }
  if (b.kind === 'line') return flip(lineRound(b, a));
  return b.kind === 'bezier' ? flip(bezierRound(b, a)) : roundRound(a, b);
}

/** Length between two positions, the short way round on a circle. */
function gapAlong(c: ResolvedCurve, t0: number, t1: number): number {
  return c.kind === 'circle' ? Math.min(curveSpan(c, t0, t1), TAU * c.r - curveSpan(c, t0, t1)) : curveSpan(c, t0, t1);
}

/** Directions closer than this (radians) are the same way: a touch, not a crossing. */
const SAME_WAY = 1e-4;

function sideOf(a: ResolvedCurve, ta: number, b: ResolvedCurve, tb: number): -1 | 0 | 1 {
  const x = cross(curveDirection(a, ta), curveDirection(b, tb));
  return Math.abs(x) <= SAME_WAY ? 0 : x > 0 ? 1 : -1;
}

/** Meetings already worked out. Curves that haven't changed are the same objects (see resolveCurve). */
const met = new WeakMap<ResolvedCurve, WeakMap<ResolvedCurve, readonly Contact[]>>();

/** Everywhere two different curves meet, their ends included, in order along A. */
export function contacts(a: ResolvedCurve, b: ResolvedCurve): readonly Contact[] {
  let byOther = met.get(a);
  if (!byOther) met.set(a, (byOther = new WeakMap()));
  let found = byOther.get(b);
  if (!found) byOther.set(b, (found = contactsOf(a, b)));
  return found;
}

function contactsOf(a: ResolvedCurve, b: ResolvedCurve): Contact[] {
  if (!boxesMeet(curveBox(a), curveBox(b), JOIN)) return [];
  // Always worked out the same way round, so both curves agree on where they meet.
  if (b.id < a.id) {
    const back = contacts(b, a).map((k): Contact => ({ ta: k.tb, tb: k.ta, side: k.side === 0 ? 0 : k.side === 1 ? -1 : 1 }));
    return back.sort((p, q) => p.ta - q.ta);
  }
  const hits: Hit[] = [];
  const put = (h: Hit) => {
    if (!hits.some((g) => gapAlong(a, g[0], h[0]) <= 2 * JOIN && gapAlong(b, g[1], h[1]) <= 2 * JOIN)) hits.push(h);
  };
  // Ends first, so a line drawn to a curve meets it exactly at its end. Both ends together before that.
  const ends = (c: ResolvedCurve) => (c.kind === 'circle' ? [] : [0, 1]);
  for (const ta of ends(a)) for (const tb of ends(b)) if (dist(curvePoint(a, ta), curvePoint(b, tb)) <= JOIN) put([ta, tb]);
  for (const ta of ends(a)) {
    const p = curvePoint(a, ta);
    const tb = closestPosition(b, p);
    if (dist(p, curvePoint(b, tb)) <= JOIN) put([ta, tb]);
  }
  for (const tb of ends(b)) {
    const p = curvePoint(b, tb);
    const ta = closestPosition(a, p);
    if (dist(p, curvePoint(a, ta)) <= JOIN) put([ta, tb]);
  }
  for (const h of rawHits(a, b)) if (h[0] >= 0 && h[0] <= 1 && h[1] >= 0 && h[1] <= 1) put(h);
  return hits.sort((p, q) => p[0] - q[0]).map(([ta, tb]) => ({ ta, tb, side: sideOf(a, ta, b, tb) }));
}

/** Where a Bézier crosses itself (at most once), or null. */
export function selfCrossing(c: ResolvedCurve): Contact | null {
  if (c.kind !== 'bezier') return null;
  // B(t) = B(s) with t ≠ s leaves two equations in t+s and t·s.
  const [, a1, a2, a3] = powers(c, c.a);
  const k = cross(a2, a3);
  const size = Math.max(dist(c.a, c.c1), dist(c.a, c.c2), dist(c.a, c.b));
  if (Math.abs(k) <= 1e-12 * size * size) return null;
  const sum = -cross(a1, a3) / k;
  const product = sum * sum - cross(a1, a2) / k;
  const disc = sum * sum - 4 * product;
  if (disc <= 0) return null;
  const ta = (sum - Math.sqrt(disc)) / 2;
  const tb = (sum + Math.sqrt(disc)) / 2;
  // Closing on its own start is a closed curve, not a crossing.
  if (ta < 0 || tb > 1 || (curveSpan(c, 0, ta) <= 2 * JOIN && curveSpan(c, tb, 1) <= 2 * JOIN) || curveSpan(c, ta, tb) <= 2 * JOIN) return null;
  return { ta, tb, side: sideOf(c, ta, c, tb) };
}
