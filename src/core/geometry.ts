// Plain 2D geometry used by the sketch: vectors, arcs, distances, boxes.
// All lengths are millimetres. Angles are radians, counter-clockwise from +X.

export type Vec = readonly [number, number];

export const TAU = Math.PI * 2;

export const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1]];
export const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1]];
export const mul = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k];
export const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1];
export const cross = (a: Vec, b: Vec): number => a[0] * b[1] - a[1] * b[0];
export const len = (a: Vec): number => Math.hypot(a[0], a[1]);
export const dist = (a: Vec, b: Vec): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const lerp = (a: Vec, b: Vec, t: number): Vec => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export const angleOf = (center: Vec, p: Vec): number => Math.atan2(p[1] - center[1], p[0] - center[0]);
export const polar = (center: Vec, r: number, angle: number): Vec => [center[0] + r * Math.cos(angle), center[1] + r * Math.sin(angle)];

/** Counter-clockwise sweep from angle a0 to angle a1, in (0, 2π]. */
export function ccwSweep(a0: number, a1: number): number {
  let s = (a1 - a0) % TAU;
  if (s <= 1e-12) s += TAU;
  return s;
}

/** The circle through three points, or null if they are (nearly) in a line. */
export function circleThrough(a: Vec, b: Vec, c: Vec): { center: Vec; r: number } | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  const scale = Math.max(dist(a, b), dist(b, c), dist(a, c));
  if (scale === 0 || Math.abs(d) < 1e-9 * scale * scale) return null;
  const a2 = a[0] * a[0] + a[1] * a[1];
  const b2 = b[0] * b[0] + b[1] * b[1];
  const c2 = c[0] * c[0] + c[1] * c[1];
  const center: Vec = [
    (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d,
    (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d,
  ];
  return { center, r: dist(center, a) };
}

/**
 * A three-point arc: from `start` to `end`, passing through `through`.
 * Returned as a counter-clockwise arc, so start and end may be swapped.
 */
export function arcThrough(start: Vec, end: Vec, through: Vec): { center: Vec; r: number; start: Vec; end: Vec; swapped: boolean } | null {
  const c = circleThrough(start, through, end);
  if (!c) return null;
  const a0 = angleOf(c.center, start);
  const sweep = ccwSweep(a0, angleOf(c.center, end));
  const mid = ccwSweep(a0, angleOf(c.center, through));
  const ccw = mid < sweep;
  return ccw ? { ...c, start, end, swapped: false } : { ...c, start: end, end: start, swapped: true };
}

/** Is angle `a` on the counter-clockwise sweep from a0 to a1? */
export function angleOnArc(a: number, a0: number, a1: number): boolean {
  let s = (a - a0) % TAU;
  if (s < 0) s += TAU;
  return s <= ccwSweep(a0, a1) + 1e-12;
}

/** Shortest distance from p to the segment a-b. */
export function distToSegment(p: Vec, a: Vec, b: Vec): number {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  if (l2 === 0) return dist(p, a);
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2));
  return dist(p, lerp(a, b, t));
}

/** Shortest distance from p to a counter-clockwise arc. */
export function distToArc(p: Vec, center: Vec, r: number, a0: number, a1: number): number {
  if (dist(p, center) > 0 && angleOnArc(angleOf(center, p), a0, a1)) return Math.abs(dist(p, center) - r);
  return Math.min(dist(p, polar(center, r, a0)), dist(p, polar(center, r, a1)));
}

/** Number of straight pieces so an arc of radius r stays within `tol` of the true curve. */
export function arcSegments(r: number, sweep: number, tol: number): number {
  if (r <= tol) return Math.max(1, Math.ceil(sweep / (Math.PI / 2)));
  const step = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - tol / r)));
  return Math.max(2, Math.min(2048, Math.ceil(sweep / step)));
}

/** Points along a counter-clockwise arc, both ends included. */
export function arcPoints(center: Vec, r: number, a0: number, sweep: number, tol: number): Vec[] {
  const n = arcSegments(r, sweep, tol);
  const pts: Vec[] = [];
  for (let i = 0; i <= n; i++) pts.push(polar(center, r, a0 + (sweep * i) / n));
  return pts;
}

export interface Box {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export function boxOf(a: Vec, b: Vec): Box {
  return { minX: Math.min(a[0], b[0]), minY: Math.min(a[1], b[1]), maxX: Math.max(a[0], b[0]), maxY: Math.max(a[1], b[1]) };
}

export function inBox(p: Vec, box: Box): boolean {
  return p[0] >= box.minX && p[0] <= box.maxX && p[1] >= box.minY && p[1] <= box.maxY;
}

/** Does the segment a-b touch the box (inside or crossing an edge)? */
export function segmentTouchesBox(a: Vec, b: Vec, box: Box): boolean {
  if (inBox(a, box) || inBox(b, box)) return true;
  // Liang-Barsky clip.
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const checks: [number, number][] = [
    [-dx, a[0] - box.minX],
    [dx, box.maxX - a[0]],
    [-dy, a[1] - box.minY],
    [dy, box.maxY - a[1]],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t);
      else t1 = Math.min(t1, t);
      if (t0 > t1) return false;
    }
  }
  return true;
}

/** Point on a cubic Bézier at t (0..1). */
export function bezierAt(a: Vec, c1: Vec, c2: Vec, b: Vec, t: number): Vec {
  const u = 1 - t;
  const k0 = u * u * u;
  const k1 = 3 * u * u * t;
  const k2 = 3 * u * t * t;
  const k3 = t * t * t;
  return [k0 * a[0] + k1 * c1[0] + k2 * c2[0] + k3 * b[0], k0 * a[1] + k1 * c1[1] + k2 * c2[1] + k3 * b[1]];
}

/** Points along a cubic Bézier, both ends included, within `tol` of the true curve. */
export function bezierPoints(a: Vec, c1: Vec, c2: Vec, b: Vec, tol: number): Vec[] {
  // The control polygon bounds how far the curve strays from its chord; split until flat enough.
  const out: Vec[] = [a];
  const split = (p0: Vec, p1: Vec, p2: Vec, p3: Vec, depth: number) => {
    const flat = Math.max(distToSegment(p1, p0, p3), distToSegment(p2, p0, p3));
    if (flat <= tol || depth >= 16) {
      out.push(p3);
      return;
    }
    const m01 = lerp(p0, p1, 0.5);
    const m12 = lerp(p1, p2, 0.5);
    const m23 = lerp(p2, p3, 0.5);
    const m012 = lerp(m01, m12, 0.5);
    const m123 = lerp(m12, m23, 0.5);
    const mid = lerp(m012, m123, 0.5);
    split(p0, m01, m012, mid, depth + 1);
    split(mid, m123, m23, p3, depth + 1);
  };
  split(a, c1, c2, b, 0);
  return out;
}

/** Corners of a regular polygon with `sides` sides around `center`, first corner at `corner`. */
export function polygonCorners(center: Vec, corner: Vec, sides: number): Vec[] {
  const r = dist(center, corner);
  const a0 = angleOf(center, corner);
  const out: Vec[] = [];
  for (let i = 0; i < sides; i++) out.push(i === 0 ? corner : polar(center, r, a0 + (TAU * i) / sides));
  return out;
}
