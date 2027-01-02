// Fit one cubic Bézier to a run of points, keeping the direction it leaves
// and arrives in. Least squares with a few rounds of moving each point to its
// nearest spot on the curve (Schneider, "An Algorithm for Automatically
// Fitting Digitized Curves", Graphics Gems, 1990).

import { add, bezierAt, dist, dot, lerp, mul, sub, type Vec } from './geometry';

/** `leave` and `arrive` are unit vectors pointing from each end into the curve. Returns the two handles. */
export function fitCurve(pts: readonly Vec[], leave: Vec, arrive: Vec): [Vec, Vec] {
  const a = pts[0]!;
  const b = pts[pts.length - 1]!;
  const along = [0];
  for (let i = 1; i < pts.length; i++) along.push(along[i - 1]! + dist(pts[i - 1]!, pts[i]!));
  const total = along[along.length - 1]! || 1;
  let ts = along.map((d) => d / total);
  let c1 = add(a, mul(leave, total / 3));
  let c2 = add(b, mul(arrive, total / 3));

  for (let round = 0; round < 24; round++) {
    let [k11, k12, k22, x1, x2] = [0, 0, 0, 0, 0];
    pts.forEach((p, i) => {
      const t = ts[i]!;
      const u = 1 - t;
      const v1 = mul(leave, 3 * u * u * t);
      const v2 = mul(arrive, 3 * u * t * t);
      const rest = sub(p, add(mul(a, u * u * u + 3 * u * u * t), mul(b, t * t * t + 3 * u * t * t)));
      k11 += dot(v1, v1);
      k12 += dot(v1, v2);
      k22 += dot(v2, v2);
      x1 += dot(rest, v1);
      x2 += dot(rest, v2);
    });
    const det = k11 * k22 - k12 * k12;
    const h1 = (x1 * k22 - x2 * k12) / det;
    const h2 = (k11 * x2 - k12 * x1) / det;
    // Handles pointing backwards would put a loop in the curve: keep the last good fit.
    if (!(h1 > total * 1e-3) || !(h2 > total * 1e-3) || h1 > total * 3 || h2 > total * 3) break;
    c1 = add(a, mul(leave, h1));
    c2 = add(b, mul(arrive, h2));
    // One Newton step per point towards its nearest spot on the new curve.
    const d1 = [mul(sub(c1, a), 3), mul(sub(c2, c1), 3), mul(sub(b, c2), 3)] as const;
    const d2 = [mul(sub(d1[1], d1[0]), 2), mul(sub(d1[2], d1[1]), 2)] as const;
    ts = ts.map((t, i) => {
      if (i === 0 || i === pts.length - 1) return t;
      const off = sub(bezierAt(a, c1, c2, b, t), pts[i]!);
      const v = lerp(lerp(d1[0], d1[1], t), lerp(d1[1], d1[2], t), t);
      const w = lerp(d2[0], d2[1], t);
      const den = dot(v, v) + dot(off, w);
      return Math.abs(den) < 1e-12 ? t : Math.max(0, Math.min(1, t - dot(off, v) / den));
    });
  }
  return [c1, c2];
}
