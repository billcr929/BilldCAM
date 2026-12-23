// Curves from Fusion as the kinds BilldCAM draws: line, arc, circle, Bézier.
// Also joins what only just misses and splits what overlaps, so the result
// has every line once and every meeting point shared.

import { dist, distToSegment, type Vec } from '../core/geometry';
import type { AddCurves, CurveInput } from '../core/sketchCommands';
import type { FusionCurve } from './read';

export type Curve =
  | { readonly kind: 'line'; readonly a: Vec; readonly b: Vec }
  /** Counter-clockwise from a to b. */
  | { readonly kind: 'arc'; readonly c: Vec; readonly r: number; readonly a: Vec; readonly b: Vec }
  | { readonly kind: 'circle'; readonly c: Vec; readonly r: number }
  | { readonly kind: 'bezier'; readonly a: Vec; readonly c1: Vec; readonly c2: Vec; readonly b: Vec };

/** mm: ends this close are the same point. Fusion's own models are good to 0.00001 mm or so. */
export const JOIN = 0.002;
/** mm: how closely a Bézier follows a spline. */
const FIT = 0.001;

const mix = (a: Vec, b: Vec, t: number): Vec => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const TAU = 2 * Math.PI;
const turn = (from: number, to: number) => (((to - from) % TAU) + TAU) % TAU;
const dir = (c: Vec, p: Vec) => Math.atan2(p[1] - c[1], p[0] - c[0]);

/** Point `t` (0 to 1) of the way along a curve. */
export function pointOn(c: Curve, t: number): Vec {
  switch (c.kind) {
    case 'line':
      return mix(c.a, c.b, t);
    case 'circle':
      return [c.c[0] + c.r * Math.cos(TAU * t), c.c[1] + c.r * Math.sin(TAU * t)];
    case 'arc': {
      const from = dir(c.c, c.a);
      const at = from + turn(from, dir(c.c, c.b)) * t;
      return [c.c[0] + c.r * Math.cos(at), c.c[1] + c.r * Math.sin(at)];
    }
    case 'bezier': {
      const [p, q, r] = [mix(c.a, c.c1, t), mix(c.c1, c.c2, t), mix(c.c2, c.b, t)];
      return mix(mix(p, q, t), mix(q, r, t), t);
    }
  }
}

/** The curve as short straight pieces, close enough to tell inside from outside. */
export function polyline(c: Curve): Vec[] {
  if (c.kind === 'line') return [c.a, c.b];
  const n = c.kind === 'bezier' ? 32 : Math.max(8, Math.ceil((c.kind === 'circle' ? TAU : turn(dir(c.c, c.a), dir(c.c, c.b))) / Math.acos(Math.max(0.9, 1 - FIT / c.r)) / 2));
  return Array.from({ length: n + 1 }, (_, i) => pointOn(c, i / n));
}

export const isRing = (c: Curve): c is Extract<Curve, { kind: 'circle' }> => c.kind === 'circle';

// --- Splines ---------------------------------------------------------------

type Nurbs = Extract<FusionCurve, { t: 'nurbs' }>;

/** Position and direction at u, using the piece between knots i and i + 1. */
function evalNurbs(n: Nurbs, u: number, i: number): { p: Vec; d: Vec } {
  const { d: deg, k } = n;
  // Weighted points, so curves with weights need no special case.
  const h = Array.from({ length: deg + 1 }, (_, j) => {
    const at = i - deg + j;
    const w = n.w?.[at] ?? 1;
    return [n.p[at]![0] * w, n.p[at]![1] * w, w];
  });
  let slope = [0, 0, 0];
  for (let r = 1; r <= deg; r++) {
    if (r === deg) {
      const s = deg / (k[i + 1]! - k[i]!);
      slope = h[deg]!.map((v, x) => (v - h[deg - 1]![x]!) * s);
    }
    for (let j = deg; j >= r; j--) {
      const lo = k[i - deg + j]!;
      const f = (u - lo) / (k[j + 1 + i - r]! - lo);
      h[j] = h[j]!.map((v, x) => h[j - 1]![x]! * (1 - f) + v * f);
    }
  }
  const [x, y, w] = h[deg] as [number, number, number];
  const p: Vec = [x / w, y / w];
  return { p, d: [(slope[0]! - p[0] * slope[2]!) / w, (slope[1]! - p[1] * slope[2]!) / w] };
}

function beziers(n: Nurbs): Curve[] {
  const out: Curve[] = [];
  const fit = (i: number, u0: number, u1: number, depth: number) => {
    const [s, e] = [evalNurbs(n, u0, i), evalNurbs(n, u1, i)];
    const h = (u1 - u0) / 3;
    const c: Curve = { kind: 'bezier', a: s.p, c1: [s.p[0] + s.d[0] * h, s.p[1] + s.d[1] * h], c2: [e.p[0] - e.d[0] * h, e.p[1] - e.d[1] * h], b: e.p };
    const off = [0.2, 0.4, 0.5, 0.6, 0.8].some((t) => dist(pointOn(c, t), evalNurbs(n, u0 + (u1 - u0) * t, i).p) > FIT);
    if (off && depth < 12) {
      const mid = (u0 + u1) / 2;
      fit(i, u0, mid, depth + 1);
      fit(i, mid, u1, depth + 1);
    } else out.push(c);
  };
  for (let i = n.d; i < n.p.length; i++) if (n.k[i + 1]! - n.k[i]! > 1e-12) fit(i, n.k[i]!, n.k[i + 1]!, 0);
  return out;
}

/** A Bézier with no bend in it, as splines seen edge-on have. */
function straight(c: Curve): boolean {
  if (c.kind !== 'bezier') return false;
  const l = dist(c.a, c.b);
  if (l < JOIN) return Math.max(dist(c.a, c.c1), dist(c.a, c.c2)) < JOIN;
  const off = (p: Vec) => Math.abs((c.b[0] - c.a[0]) * (p[1] - c.a[1]) - (c.b[1] - c.a[1]) * (p[0] - c.a[0])) / l;
  return off(c.c1) < JOIN / 2 && off(c.c2) < JOIN / 2;
}

/** One curve from the file as BilldCAM's kinds. What has no length from above (an upright edge) is dropped. */
export function convert(c: FusionCurve): Curve[] {
  switch (c.t) {
    case 'line':
      return dist(c.a, c.b) < JOIN ? [] : [{ kind: 'line', a: c.a, b: c.b }];
    case 'poly':
      return c.p.slice(1).flatMap((b, i) => convert({ t: 'line', a: c.p[i]!, b }));
    case 'circle':
      return [{ kind: 'circle', c: c.c, r: c.r }];
    case 'arc': {
      const from = dir(c.c, c.a);
      const ccw = turn(from, dir(c.c, c.m)) < turn(from, dir(c.c, c.b));
      const arc: Curve = { kind: 'arc', c: c.c, r: c.r, a: ccw ? c.a : c.b, b: ccw ? c.b : c.a };
      return dist(c.a, c.b) < JOIN && dist(c.a, c.m) < JOIN ? [] : [arc];
    }
    case 'nurbs':
      return beziers(c).flatMap((b): Curve[] => {
        if (b.kind !== 'bezier' || !straight(b)) return [b];
        return dist(b.a, b.b) < JOIN ? [] : [{ kind: 'line', a: b.a, b: b.b }];
      });
  }
}

// --- Joining and splitting --------------------------------------------------

/** Looks points up by place, so ends that nearly meet become one point. */
class Points {
  private readonly cells = new Map<string, Vec[]>();
  readonly all: Vec[] = [];

  at(p: Vec): Vec {
    const [i, j] = [Math.round(p[0] / JOIN), Math.round(p[1] / JOIN)];
    for (let x = i - 1; x <= i + 1; x++)
      for (let y = j - 1; y <= j + 1; y++) {
        const hit = this.cells.get(`${x},${y}`)?.find((q) => dist(p, q) <= JOIN);
        if (hit) return hit;
      }
    const key = `${i},${j}`;
    this.cells.set(key, [...(this.cells.get(key) ?? []), p]);
    this.all.push(p);
    return p;
  }
}

/** The arc from a to b with its ends exactly on it: the centre moves a hair when the ends were joined. */
function exactArc(a: Vec, b: Vec, r: number, like: Vec, long: boolean): Curve {
  const half = dist(a, b) / 2;
  const radius = Math.max(r, half);
  const rise = Math.sqrt(Math.max(0, radius * radius - half * half));
  // Left of a to b for less than half a turn, right for more.
  const n: Vec = [-(b[1] - a[1]) / (2 * half), (b[0] - a[0]) / (2 * half)];
  const s = long ? -rise : rise;
  const c: Vec = [(a[0] + b[0]) / 2 + n[0] * s, (a[1] + b[1]) / 2 + n[1] * s];
  // A sliver of a big circle: a tiny change in its ends must not move it.
  return dist(c, like) > 1 && half < 0.05 ? { kind: 'line', a, b } : { kind: 'arc', c, r: radius, a, b };
}

/** How far along the curve a point on it is, or null when it isn't on it or is one of its ends. */
function along(c: Curve, p: Vec): number | null {
  const between = (t: number) => (dist(pointOn(c, t), p) <= JOIN && (c.kind === 'circle' || (dist(c.a, p) > JOIN && dist(c.b, p) > JOIN)) ? t : null);
  switch (c.kind) {
    case 'line': {
      const [dx, dy] = [c.b[0] - c.a[0], c.b[1] - c.a[1]];
      const t = ((p[0] - c.a[0]) * dx + (p[1] - c.a[1]) * dy) / (dx * dx + dy * dy);
      return t > 0 && t < 1 ? between(t) : null;
    }
    case 'circle':
      return Math.abs(dist(c.c, p) - c.r) <= JOIN ? between(turn(0, dir(c.c, p)) / TAU) : null;
    case 'arc': {
      if (Math.abs(dist(c.c, p) - c.r) > JOIN) return null;
      const from = dir(c.c, c.a);
      const t = turn(from, dir(c.c, p)) / turn(from, dir(c.c, c.b));
      return t < 1 ? between(t) : null;
    }
    case 'bezier': {
      const reach = Math.max(dist(c.a, c.c1), dist(c.c1, c.c2), dist(c.c2, c.b)) * 3;
      if (dist(c.a, p) > reach) return null;
      let [best, step] = [0, 1 / 32];
      for (let i = 1; i <= 32; i++) if (dist(pointOn(c, i / 32), p) < dist(pointOn(c, best), p)) best = i / 32;
      for (; step > 1e-9; step /= 2) {
        for (const t of [best - step, best + step]) if (t > 0 && t < 1 && dist(pointOn(c, t), p) < dist(pointOn(c, best), p)) best = t;
      }
      return best > 0 && best < 1 ? between(best) : null;
    }
  }
}

/** How far a point is from a curve. */
function offLine(c: Curve, p: Vec): number {
  const line = polyline(c);
  return Math.min(...line.slice(1).map((b, i) => distToSegment(p, line[i]!, b)));
}

function cutBezier(c: Extract<Curve, { kind: 'bezier' }>, t: number): [typeof c, typeof c] {
  const [p, q, r] = [mix(c.a, c.c1, t), mix(c.c1, c.c2, t), mix(c.c2, c.b, t)];
  const [s, u] = [mix(p, q, t), mix(q, r, t)];
  const m = mix(s, u, t);
  return [{ kind: 'bezier', a: c.a, c1: p, c2: s, b: m }, { kind: 'bezier', a: m, c1: u, c2: r, b: c.b }];
}

/**
 * The same drawing with ends that nearly meet joined, curves split wherever
 * another one ends on them, and each piece kept once.
 */
export function tidy(curves: readonly Curve[]): Curve[] {
  const points = new Points();
  const long = (c: Extract<Curve, { kind: 'arc' }>) => turn(dir(c.c, c.a), dir(c.c, c.b)) > Math.PI;
  const joined = curves.map((c): Curve | null => {
    if (c.kind === 'circle') return c;
    const [a, b] = [points.at(c.a), points.at(c.b)];
    if (c.kind === 'bezier') return { ...c, a, b };
    if (a === b) return c.kind === 'arc' && long(c) ? { kind: 'circle', c: c.c, r: c.r } : null;
    return c.kind === 'line' ? { kind: 'line', a, b } : exactArc(a, b, c.r, c.c, long(c));
  });

  const out: Curve[] = [];
  const cells = new Map<string, Curve[]>();
  const add = (c: Curve) => {
    // The same piece again, drawn either way round: it has the same ends and its middle is on this one.
    const m = pointOn(c, 0.5);
    const cell = c.kind === 'circle' ? `o${Math.round(c.c[0])},${Math.round(c.c[1])}` : [c.a, c.b].map((p) => p.join()).sort().join('|');
    const had = cells.get(cell) ?? [];
    if (had.some((o) => (c.kind === 'circle' ? isRing(o) && dist(o.c, c.c) <= JOIN && Math.abs(o.r - c.r) <= JOIN : !isRing(o) && offLine(o, m) <= JOIN * 2))) return;
    cells.set(cell, [...had, c]);
    out.push(c);
  };
  for (const c of joined) {
    if (!c) continue;
    const at = points.all
      .map((p) => ({ p, t: along(c, p) }))
      .filter((x): x is { p: Vec; t: number } => x.t !== null)
      .sort((x, y) => x.t - y.t);
    if (at.length === 0) add(c);
    else if (c.kind === 'line') [c.a, ...at.map((x) => x.p)].forEach((a, i) => add({ kind: 'line', a, b: at[i]?.p ?? c.b }));
    else if (c.kind === 'bezier') {
      let rest: Extract<Curve, { kind: 'bezier' }> = c;
      let done = 0;
      for (const { p, t } of at) {
        const [l, r] = cutBezier(rest, (t - done) / (1 - done));
        add({ ...l, b: p });
        rest = { ...r, a: p };
        done = t;
      }
      add(rest);
    } else {
      // A circle with one point on it is cut at the far side too: an arc needs two ends.
      const stops = c.kind === 'arc' ? [{ p: c.a, t: 0 }, ...at, { p: c.b, t: 1 }] : [...at, ...(at.length === 1 ? [{ p: points.at(pointOn(c, at[0]!.t + 0.5)), t: at[0]!.t + 0.5 }] : []), { p: at[0]!.p, t: at[0]!.t + 1 }];
      const sweep = c.kind === 'arc' ? turn(dir(c.c, c.a), dir(c.c, c.b)) : TAU;
      for (let i = 1; i < stops.length; i++) {
        const [a, b] = [stops[i - 1]!, stops[i]!];
        add(exactArc(a.p, b.p, c.r, c.c, (b.t - a.t) * sweep > Math.PI));
      }
    }
  }
  return out;
}

/** Straight pieces that carry on in one line, with nothing else meeting between them, as one line. */
export function mergeLines(curves: readonly Curve[]): Curve[] {
  const key = (p: Vec) => p.join();
  const at = new Map<string, Set<number>>();
  const all: (Curve | null)[] = [...curves];
  const link = (i: number) => {
    const c = all[i]!;
    if (c && c.kind !== 'circle') for (const p of [c.a, c.b]) at.set(key(p), (at.get(key(p)) ?? new Set()).add(i));
  };
  all.forEach((_, i) => link(i));
  for (const [k, here] of at) {
    if (here.size !== 2) continue;
    const [i, j] = [...here] as [number, number];
    const [c, d] = [all[i], all[j]];
    if (c?.kind !== 'line' || d?.kind !== 'line') continue;
    const a = key(c.a) === k ? c.b : c.a;
    const b = key(d.a) === k ? d.b : d.a;
    const p = key(c.a) === k ? c.a : c.b;
    const l = dist(a, b);
    if (l < JOIN || Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) / l > JOIN / 2 || dist(a, p) + dist(p, b) - l > JOIN) continue;
    all[i] = { kind: 'line', a, b };
    all[j] = null;
    at.get(key(b))!.delete(j);
    at.get(key(b))!.add(i);
  }
  return all.filter((c) => c !== null);
}

/** Curves as the points and curves of an "add to the sketch" command, in the same order. */
export function toCommand(curves: readonly Curve[], move: (p: Vec) => Vec = (p) => p): Pick<AddCurves, 'points' | 'curves'> {
  const points: { x: number; y: number }[] = [];
  const known = new Map<string, number>();
  const at = (p: Vec): number => {
    const k = p.join();
    const had = known.get(k);
    if (had !== undefined) return had;
    const [x, y] = move(p);
    known.set(k, points.push({ x, y }) - 1);
    return points.length - 1;
  };
  const out = curves.map((c): CurveInput => {
    switch (c.kind) {
      case 'line':
        return { kind: 'line', a: at(c.a), b: at(c.b) };
      case 'arc':
        return { kind: 'arc', center: at(c.c), start: at(c.a), end: at(c.b) };
      case 'circle':
        return { kind: 'circle', center: at(c.c), r: c.r };
      case 'bezier':
        return { kind: 'bezier', a: at(c.a), c1: at(c.c1), c2: at(c.c2), b: at(c.b) };
    }
  });
  return { points, curves: out };
}
