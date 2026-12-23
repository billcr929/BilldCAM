// Turns the dense points of a traced outline into the fewest true lines, arcs,
// circles and curves that follow it.
//
// 1. Sharp corners are found first and put back where the two sides meet,
//    because every picture rounds them off by a pixel or so.
// 2. Between corners, a shortest-path search picks the cheapest chain of
//    pieces: every piece costs something, and so does straying from the points.
//    A true arc is cheaper as one arc than as curves or many lines.
// 3. The pieces are then joined exactly: lines at their crossing, arcs
//    tangent to the lines beside them, curves leaving in the same direction.

import type { Polyline } from './contour';

export type Pt = readonly [number, number];

export type Piece =
  | { readonly kind: 'line'; readonly a: Pt; readonly b: Pt }
  /** `turn` is +1 when the angle grows from a to b, -1 when it shrinks. */
  | { readonly kind: 'arc'; readonly a: Pt; readonly b: Pt; readonly center: Pt; readonly turn: 1 | -1 }
  | { readonly kind: 'bezier'; readonly a: Pt; readonly c1: Pt; readonly c2: Pt; readonly b: Pt }
  | { readonly kind: 'circle'; readonly center: Pt; readonly r: number };

export interface FitOptions {
  /** How far, in pixels, a piece may usually stray from the outline. */
  readonly tolerance: number;
  /** Turns sharper than this many degrees become corners. 180 keeps none. */
  readonly corner: number;
  /** How far the picture's own softness rounds corners off, in pixels. */
  readonly blur: number;
  /** Make lines that are level or upright to within the tolerance exactly so. */
  readonly square: boolean;
}

/** What each kind of piece costs. Straying by the whole tolerance along one pixel costs 1.5. */
const COST = { line: 6, arc: 10, bezier: 12.5 } as const;
/** Most places in one run where pieces may meet. More is slower and no better. */
const MAX_BREAKS = 150;
/** The most a piece pays for heading off the outline's own direction where it joins the next one smoothly. */
const KINK = 9;
/** A kink of this many degrees costs 1; twice that costs 4. */
const KINK_ANGLE = 2;

const sub = (a: Pt, b: Pt): Pt => [a[0] - b[0], a[1] - b[1]];
const along = (a: Pt, d: Pt, k: number): Pt => [a[0] + d[0] * k, a[1] + d[1] * k];
const dot = (a: Pt, b: Pt) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Pt, b: Pt) => a[0] * b[1] - a[1] * b[0];
const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const neg = (a: Pt): Pt => [-a[0], -a[1]];
const unit = (a: Pt): Pt => {
  const l = Math.hypot(a[0], a[1]);
  return l > 0 ? [a[0] / l, a[1] / l] : [1, 0];
};
const DEG = Math.PI / 180;

interface Line {
  /** A point on it and its direction of travel. */
  readonly p: Pt;
  readonly d: Pt;
}

/** Best line through points from..to, heading from the first to the last. */
function lineThrough(pts: readonly Pt[], from: number, to: number): Line {
  let sx = 0;
  let sy = 0;
  const n = to - from + 1;
  for (let i = from; i <= to; i++) {
    sx += pts[i]![0];
    sy += pts[i]![1];
  }
  const p: Pt = [sx / n, sy / n];
  let xx = 0;
  let xy = 0;
  let yy = 0;
  for (let i = from; i <= to; i++) {
    const dx = pts[i]![0] - p[0];
    const dy = pts[i]![1] - p[1];
    xx += dx * dx;
    xy += dx * dy;
    yy += dy * dy;
  }
  const angle = Math.atan2(2 * xy, xx - yy) / 2;
  const d: Pt = [Math.cos(angle), Math.sin(angle)];
  return { p, d: dot(d, sub(pts[to]!, pts[from]!)) < 0 ? neg(d) : d };
}

function meet(a: Line, b: Line): Pt | null {
  const c = cross(a.d, b.d);
  if (Math.abs(c) < 1e-6) return null;
  return along(a.p, a.d, cross(sub(b.p, a.p), b.d) / c);
}
const footOn = (l: Line, p: Pt): Pt => along(l.p, l.d, dot(sub(p, l.p), l.d));
const offLine = (l: Line, p: Pt) => cross(l.d, sub(p, l.p));

/** Where the outline is and which way it heads at point i, smoothed over points lo..hi. */
function headingAt(pts: readonly Pt[], i: number, lo: number, hi: number): Line {
  const n = hi - lo + 1;
  const o = pts[i]!;
  if (n < 4) return { p: o, d: unit(sub(pts[hi]!, pts[lo]!)) };
  // Least-squares parabola in the step count from i, so its slope at 0 is the heading.
  let [s1, s2, s3, s4] = [0, 0, 0, 0];
  let [x0, x1, x2, y0, y1, y2] = [0, 0, 0, 0, 0, 0];
  for (let k = lo; k <= hi; k++) {
    const t = k - i;
    const x = pts[k]![0] - o[0];
    const y = pts[k]![1] - o[1];
    s1 += t;
    s2 += t * t;
    s3 += t * t * t;
    s4 += t * t * t * t;
    x0 += x;
    x1 += x * t;
    x2 += x * t * t;
    y0 += y;
    y1 += y * t;
    y2 += y * t * t;
  }
  const det = n * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s2 * s3) + s2 * (s1 * s3 - s2 * s2);
  if (Math.abs(det) < 1e-9) return { p: o, d: unit(sub(pts[hi]!, pts[lo]!)) };
  const at = (a: number, b: number, c: number) => (a * (s2 * s4 - s3 * s3) - s1 * (b * s4 - c * s3) + s2 * (b * s3 - c * s2)) / det;
  const slope = (a: number, b: number, c: number) => (n * (b * s4 - c * s3) - a * (s1 * s4 - s2 * s3) + s2 * (s1 * c - s2 * b)) / det;
  return { p: [o[0] + at(x0, x1, x2), o[1] + at(y0, y1, y2)], d: unit([slope(x0, x1, x2), slope(y0, y1, y2)]) };
}

interface Circle {
  readonly c: Pt;
  readonly r: number;
}

/** Best circle through points from..to (every `skip`-th), or null when they are as good as straight. */
function circleOf(pts: readonly Pt[], from: number, to: number, skip: number): Circle | null {
  let n = 0;
  let mx = 0;
  let my = 0;
  for (let i = from; i <= to; i += skip) {
    mx += pts[i]![0];
    my += pts[i]![1];
    n++;
  }
  if (n < 4) return null;
  mx /= n;
  my /= n;
  let [xx, xy, yy, xz, yz, zz] = [0, 0, 0, 0, 0, 0];
  for (let i = from; i <= to; i += skip) {
    const x = pts[i]![0] - mx;
    const y = pts[i]![1] - my;
    const z = x * x + y * y;
    xx += x * x;
    xy += x * y;
    yy += y * y;
    xz += x * z;
    yz += y * z;
    zz += z;
  }
  const det = xx * yy - xy * xy;
  if (det < 1e-9 * zz * zz) return null;
  let cx = (xz * yy - yz * xy) / (2 * det);
  let cy = (yz * xx - xz * xy) / (2 * det);
  let r = Math.sqrt(cx * cx + cy * cy + zz / n);
  // The sums above pull short arcs in too tight; a few steps on true distance put that right.
  for (let round = 0; round < 4; round++) {
    let [a, b, c, d, e, f, g, h, k] = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = from; i <= to; i += skip) {
      const x = pts[i]![0] - mx - cx;
      const y = pts[i]![1] - my - cy;
      const l = Math.hypot(x, y) || 1e-9;
      const u = x / l;
      const v = y / l;
      const off = l - r;
      a += u * u;
      b += u * v;
      c += u;
      d += v * v;
      e += v;
      f += 1;
      g += u * off;
      h += v * off;
      k += off;
    }
    const det3 = a * (d * f - e * e) - b * (b * f - e * c) + c * (b * e - d * c);
    if (Math.abs(det3) < 1e-9) break;
    const dx = (g * (d * f - e * e) - b * (h * f - e * k) + c * (h * e - d * k)) / det3;
    const dy = (a * (h * f - k * e) - g * (b * f - e * c) + c * (b * k - h * c)) / det3;
    const dr = (a * (d * k - e * h) - b * (b * k - h * c) + g * (b * e - d * c)) / det3;
    if (!Number.isFinite(dx + dy + dr) || Math.abs(dx) + Math.abs(dy) > r) break;
    cx += dx;
    cy += dy;
    r += dr;
    if (Math.abs(dx) + Math.abs(dy) + Math.abs(dr) < 1e-4) break;
  }
  return r > 0 && r < 1e5 ? { c: [mx + cx, my + cy], r } : null;
}

/** How far points from..to turn around a centre, signed. */
function sweepOf(pts: readonly Pt[], from: number, to: number, c: Pt, skip: number): number {
  let total = 0;
  let prev = sub(pts[from]!, c);
  for (let i = from + skip; ; i += skip) {
    const k = Math.min(i, to);
    const v = sub(pts[k]!, c);
    total += Math.atan2(cross(prev, v), dot(prev, v));
    prev = v;
    if (k === to) break;
  }
  return total;
}

interface Handles {
  readonly c1: Pt;
  readonly c2: Pt;
  /** Sum of squared strays, scaled to one per point, and the worst one. */
  readonly error: number;
  readonly worst: number;
}

/**
 * The curve from a to b that leaves along `leave` and arrives along `arrive`
 * (both in the direction of travel) and stays closest to the points between.
 */
function curveOf(pts: readonly Pt[], from: number, to: number, a: Pt, b: Pt, leave: Pt, arrive: Pt, samples: number): Handles {
  const n = Math.min(samples, to - from + 1);
  const px: number[] = [];
  const py: number[] = [];
  const ts: number[] = [];
  let total = 0;
  for (let k = 0; k < n; k++) {
    const q = k === 0 ? a : k === n - 1 ? b : pts[from + Math.round(((to - from) * k) / (n - 1))]!;
    if (k > 0) total += Math.hypot(q[0] - px[k - 1]!, q[1] - py[k - 1]!);
    px.push(q[0]);
    py.push(q[1]);
    ts.push(total);
  }
  for (let k = 0; k < n; k++) ts[k] = total > 0 ? ts[k]! / total : k / (n - 1);
  const back = neg(arrive);
  let h1 = total / 3;
  let h2 = total / 3;
  let error = Infinity;
  let worst = Infinity;
  let best = { h1, h2 };
  for (let round = 0; round < 5; round++) {
    let [k11, k12, k22, x1, x2] = [0, 0, 0, 0, 0];
    const lb = dot(leave, back);
    for (let k = 1; k < n - 1; k++) {
      const t = ts[k]!;
      const u = 1 - t;
      const b1 = 3 * u * u * t;
      const b2 = 3 * u * t * t;
      const ka = u * u * u + b1;
      const kb = t * t * t + b2;
      const rx = px[k]! - a[0] * ka - b[0] * kb;
      const ry = py[k]! - a[1] * ka - b[1] * kb;
      k11 += b1 * b1;
      k12 += b1 * b2 * lb;
      k22 += b2 * b2;
      x1 += b1 * (rx * leave[0] + ry * leave[1]);
      x2 += b2 * (rx * back[0] + ry * back[1]);
    }
    const det = k11 * k22 - k12 * k12;
    if (Math.abs(det) > 1e-9) {
      h1 = (x1 * k22 - x2 * k12) / det;
      h2 = (k11 * x2 - k12 * x1) / det;
    }
    // Handles must point forwards and not reach past each other, or the curve gets a loop or a cusp.
    h1 = Math.min(total, Math.max(total * 0.02, h1));
    h2 = Math.min(total, Math.max(total * 0.02, h2));
    const c1x = a[0] + leave[0] * h1;
    const c1y = a[1] + leave[1] * h1;
    const c2x = b[0] + back[0] * h2;
    const c2y = b[1] + back[1] * h2;
    let sum = 0;
    let max = 0;
    for (let k = 1; k < n - 1; k++) {
      let t = ts[k]!;
      let u = 1 - t;
      const d1x = 3 * (u * u * (c1x - a[0]) + 2 * u * t * (c2x - c1x) + t * t * (b[0] - c2x));
      const d1y = 3 * (u * u * (c1y - a[1]) + 2 * u * t * (c2y - c1y) + t * t * (b[1] - c2y));
      const ex = u * u * u * a[0] + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * b[0] - px[k]!;
      const ey = u * u * u * a[1] + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * b[1] - py[k]!;
      const l2 = d1x * d1x + d1y * d1y;
      // Only the stray sideways to the curve counts; the rest is where along it the point is measured.
      const off = l2 > 1e-12 ? Math.abs(ex * d1y - ey * d1x) / Math.sqrt(l2) : Math.hypot(ex, ey);
      sum += off * off;
      if (off > max) max = off;
      if (l2 > 1e-12) {
        t -= (ex * d1x + ey * d1y) / l2;
        u = 1 - t;
        ts[k] = Math.min(1, Math.max(0, t));
      }
    }
    if (sum < error) {
      const stuck = sum > error * 0.98;
      error = sum;
      worst = max;
      best = { h1, h2 };
      if (stuck) break;
    }
  }
  return { c1: along(a, leave, best.h1), c2: along(b, back, best.h2), error: (error * (to - from + 1)) / Math.max(1, n - 2), worst };
}

/** The outline between two corners (or a whole outline with none), ready to be cut into pieces. */
interface Run {
  readonly pts: readonly Pt[];
  /** Points before the start and after the end, when the outline carries on smoothly there. */
  readonly lead: number;
  /** pts[lead .. last] is the run itself. */
  readonly last: number;
  readonly closed: boolean;
}

interface Choice {
  readonly kind: 'line' | 'arc' | 'bezier';
  readonly from: number;
  readonly to: number;
}

/** Points either side used to work out a heading: more when the outline is rough. */
const reach = (tolerance: number) => Math.round(3 + 6 * tolerance);

function headingIn(run: Run, i: number, tolerance: number): Line {
  const w = reach(tolerance);
  const lo = run.closed ? Math.max(0, i - w) : Math.max(run.lead, i - w);
  const hi = run.closed ? Math.min(run.pts.length - 1, i + w) : Math.min(run.last, i + w);
  // At an end only one side can be seen: look a little further along it.
  if (hi - lo < w + 2) return i - lo < hi - i ? headingAt(run.pts, i, lo, Math.min(run.last, i + 2 * w)) : headingAt(run.pts, i, Math.max(run.lead, i - 2 * w), hi);
  return headingAt(run.pts, i, lo, hi);
}

/** Cut a run into the cheapest chain of pieces. */
function choose(run: Run, tolerance: number): Choice[] {
  const { pts, lead, last } = run;
  const n = last - lead;
  const every = Math.max(1, Math.ceil(n / MAX_BREAKS), n > 24 ? 2 : 1);
  const breaks: number[] = [];
  for (let i = lead; i < last; i += every) breaks.push(i);
  if (breaks.length > 1 && last - breaks[breaks.length - 1]! < Math.max(2, every / 2)) breaks.pop();
  breaks.push(last);
  const m = breaks.length;
  const headings = breaks.map((i) => headingIn(run, i, tolerance));
  const ends = breaks.map((i, k) => (run.closed || (k > 0 && k < m - 1) ? headings[k]!.p : pts[i]!));
  // Running sums, so the best line for any stretch comes straight from two of them.
  const o = pts[lead]!;
  const sums = [new Float64Array(n + 2), new Float64Array(n + 2), new Float64Array(n + 2), new Float64Array(n + 2), new Float64Array(n + 2)] as const;
  for (let i = 0; i <= n; i++) {
    const x = pts[lead + i]![0] - o[0];
    const y = pts[lead + i]![1] - o[1];
    [x, y, x * x, x * y, y * y].forEach((v, s) => (sums[s]![i + 1] = sums[s]![i]! + v));
  }
  const per = 1.5 / (tolerance * tolerance);
  const limit = 2 * tolerance;
  // Neighbouring strays go together, so a long stretch says less than its number of points suggests.
  const weigh = (error: number, k: number) => error * per * (k <= 40 ? 1 : (40 + 0.3 * (k - 40)) / k);

  /**
   * Chords and short arcs can follow a flowing curve closely and still look
   * faceted, so each end pays for not heading the way the outline does there.
   */
  const kink = (k: number, d: Pt): number => {
    if (!run.closed && (k === 0 || k === m - 1)) return 0;
    const off = Math.atan2(Math.abs(cross(headings[k]!.d, d)), dot(headings[k]!.d, d)) / DEG;
    return Math.min(KINK, (off / KINK_ANGLE) ** 2);
  };

  const lineCost = (i: number, j: number): number => {
    const from = breaks[i]!;
    const to = breaks[j]!;
    const k = to - from + 1;
    const s = sums.map((a) => a[to - lead + 1]! - a[from - lead]!);
    const xx = s[2]! - (s[0]! * s[0]!) / k;
    const xy = s[3]! - (s[0]! * s[1]!) / k;
    const yy = s[4]! - (s[1]! * s[1]!) / k;
    const error = Math.max(0, (xx + yy - Math.hypot(xx - yy, 2 * xy)) / 2);
    if (error > k * limit * limit) return Infinity;
    const l = lineThrough(pts, from, to);
    const skip = Math.max(1, Math.floor(k / 40));
    for (let i = from; i <= to; i += skip) if (Math.abs(offLine(l, pts[i]!)) > limit) return Infinity;
    return COST.line + weigh(error, k) + kink(i, l.d) + kink(j, l.d);
  };
  const arcCost = (i0: number, j0: number): number => {
    const from = breaks[i0]!;
    const to = breaks[j0]!;
    const k = to - from + 1;
    if (k < 6) return Infinity;
    const skip = Math.max(1, Math.floor(k / 24));
    const c = circleOf(pts, from, to, skip);
    if (!c) return Infinity;
    let error = 0;
    let count = 0;
    for (let i = from; i <= to; i += skip) {
      const off = Math.abs(dist(pts[i]!, c.c) - c.r);
      if (off > limit) return Infinity;
      error += off * off;
      count++;
    }
    const sweep = sweepOf(pts, from, to, c.c, skip);
    if (Math.abs(sweep) < 15 * DEG || Math.abs(sweep) > 270 * DEG) return Infinity;
    const turn = sweep < 0 ? -1 : 1;
    return COST.arc + weigh((error / count) * k, k) + kink(i0, headingOnCircle(c, turn, pts[from]!)) + kink(j0, headingOnCircle(c, turn, pts[to]!));
  };
  const curveCost = (i: number, j: number): number => {
    const from = breaks[i]!;
    const to = breaks[j]!;
    if (to - from < 4) return Infinity;
    const h = curveOf(pts, from, to, ends[i]!, ends[j]!, headings[i]!.d, headings[j]!.d, 22);
    return h.worst > limit ? Infinity : COST.bezier + weigh(h.error, to - from + 1);
  };

  const best = new Float64Array(m).fill(Infinity);
  const cameFrom = new Int32Array(m);
  const kinds: Choice['kind'][] = new Array<Choice['kind']>(m).fill('line');
  best[0] = 0;
  for (let i = 0; i < m - 1; i++) {
    let misses = 0;
    for (let j = i + 1; j < m && misses < 4; j++) {
      const line = lineCost(i, j);
      const arc = arcCost(i, j);
      // A curve can't cost less than a line or an arc that already fits well.
      const curve = Math.min(line, arc) < COST.bezier ? Infinity : curveCost(i, j);
      let cost = Math.min(line, arc, curve);
      if (cost === Infinity) {
        misses++;
        if (j > i + 1) continue;
        cost = 1000;
      } else misses = 0;
      if (best[i]! + cost < best[j]!) {
        best[j] = best[i]! + cost;
        cameFrom[j] = i;
        kinds[j] = cost === arc ? 'arc' : cost === curve ? 'bezier' : 'line';
      }
    }
  }
  const out: Choice[] = [];
  for (let j = m - 1; j > 0; j = cameFrom[j]!) out.push({ kind: kinds[j]!, from: breaks[cameFrom[j]!]!, to: breaks[j]! });
  return out.reverse();
}

interface Shape extends Choice {
  readonly run: Run;
  line?: Line;
  circle?: Circle;
  turn?: 1 | -1;
}

/** Fit each chosen line and arc on its own points, keeping clear of the ends, which belong half to the next piece. */
function shapesOf(run: Run, choices: readonly Choice[], opt: FitOptions): Shape[] {
  return choices.map((c) => {
    const n = c.to - c.from;
    const clear = Math.min(2, Math.floor(n / 6));
    const from = c.from + clear;
    const to = c.to - clear;
    const s: Shape = { ...c, run };
    if (c.kind === 'line') {
      let line = lineThrough(run.pts, from, to);
      if (opt.square) {
        const half = dist(run.pts[c.from]!, run.pts[c.to]!) / 2;
        // Only as much as the picture leaves in doubt, so a line drawn at a slight angle keeps it.
        const near = Math.min(0.6, opt.tolerance);
        if (Math.abs(line.d[1]) * half < near) line = { p: line.p, d: [Math.sign(line.d[0]), 0] };
        else if (Math.abs(line.d[0]) * half < near) line = { p: line.p, d: [0, Math.sign(line.d[1])] };
      }
      s.line = line;
    } else if (c.kind === 'arc') {
      const skip = Math.max(1, Math.floor(n / 200));
      const circle = circleOf(run.pts, from, to, skip) ?? circleOf(run.pts, c.from, c.to, 1);
      if (!circle) return { ...c, kind: 'bezier', run };
      s.circle = circle;
      s.turn = sweepOf(run.pts, c.from, c.to, circle.c, skip) < 0 ? -1 : 1;
    }
    return s;
  });
}

const headingOnCircle = (c: Circle, turn: 1 | -1, p: Pt): Pt => {
  const v = unit(sub(p, c.c));
  return turn === 1 ? [-v[1], v[0]] : [v[1], -v[0]];
};

/** Arcs that run smoothly into a straight side are moved to meet it exactly tangent, as a drawn fillet does. */
function settleArcs(shapes: Shape[], closed: boolean, hard: (i: number) => boolean, tolerance: number) {
  const n = shapes.length;
  const beside = (i: number, step: 1 | -1): Line | undefined => {
    const j = (i + step + n) % n;
    if ((!closed && (i + step < 0 || i + step >= n)) || j === i || hard(step === 1 ? j : i)) return undefined;
    return shapes[j]!.line;
  };
  shapes.forEach((s, i) => {
    if (!s.circle || !s.turn) return;
    const { c, r } = s.circle;
    const slack = Math.max(1.5 * tolerance, 0.04 * r);
    const tangent = [beside(i, -1), beside(i, 1)].filter((l): l is Line => l !== undefined && Math.abs(offLine(l, c) * s.turn! - r) < slack);
    const [l1, l2] = tangent;
    if (!l1) return;
    // The centre sits one radius to the side the arc turns.
    const at = (l: Line, r: number): Line => ({ p: along(l.p, [-l.d[1], l.d[0]], r * s.turn!), d: l.d });
    let fit = (radius: number): Circle => ({ c: footOn(at(l1, radius), c), r: radius });
    if (l2 && Math.abs(cross(l1.d, l2.d)) > 0.05) fit = (radius) => ({ c: meet(at(l1, radius), at(l2, radius))!, r: radius });
    const stray = (radius: number) => {
      const q = fit(radius);
      let e = 0;
      for (let k = s.from; k <= s.to; k++) e += (dist(s.run.pts[k]!, q.c) - q.r) ** 2;
      return e;
    };
    // Smallest total stray, by narrowing in on the radius.
    let lo = r * 0.7;
    let hi = r * 1.4;
    for (let k = 0; k < 30; k++) {
      const a = lo + (hi - lo) * 0.382;
      const b = lo + (hi - lo) * 0.618;
      if (stray(a) < stray(b)) hi = b;
      else lo = a;
    }
    const settled = fit((lo + hi) / 2);
    const rms = Math.sqrt(stray(settled.r) / (s.to - s.from + 1));
    if (rms < tolerance) s.circle = settled;
  });
}

function circlesMeet(a: Circle, b: Circle, near: Pt): Pt | null {
  const d = dist(a.c, b.c);
  if (d < 1e-9) return null;
  const x = (a.r * a.r - b.r * b.r + d * d) / (2 * d);
  const h2 = a.r * a.r - x * x;
  const u = unit(sub(b.c, a.c));
  const m = along(a.c, u, x);
  if (h2 < 0) return along(a.c, u, Math.sign(x) * a.r);
  const v: Pt = [-u[1], u[0]];
  const p = along(m, v, Math.sqrt(h2));
  const q = along(m, v, -Math.sqrt(h2));
  return dist(p, near) < dist(q, near) ? p : q;
}
function lineMeetsCircle(l: Line, c: Circle, near: Pt): Pt {
  const foot = footOn(l, c.c);
  const h2 = c.r * c.r - dist(foot, c.c) ** 2;
  if (h2 <= 0) return foot;
  const p = along(foot, l.d, Math.sqrt(h2));
  const q = along(foot, l.d, -Math.sqrt(h2));
  return dist(p, near) < dist(q, near) ? p : q;
}
const onCircle = (c: Circle, p: Pt): Pt => along(c.c, unit(sub(p, c.c)), c.r);

/** Where two neighbouring pieces meet, given the spot on the outline where one hands over to the other. */
function joint(a: Shape, b: Shape, spot: Pt, most: number): Pt {
  let p: Pt | null = null;
  if (a.line && b.line) p = Math.abs(cross(a.line.d, b.line.d)) > 0.03 ? meet(a.line, b.line) : footOn(a.line, spot);
  else if (a.line && b.circle) p = lineMeetsCircle(a.line, b.circle, spot);
  else if (a.circle && b.line) p = lineMeetsCircle(b.line, a.circle, spot);
  else if (a.circle && b.circle) p = circlesMeet(a.circle, b.circle, spot);
  else if (a.line ?? b.line) p = footOn((a.line ?? b.line)!, spot);
  else if (a.circle ?? b.circle) p = onCircle((a.circle ?? b.circle)!, spot);
  return p && dist(p, spot) <= most ? p : spot;
}

/**
 * Farthest that points from..to of an outline get from a piece meant to follow them. Points are matched
 * to about the same way along the piece, so the far side of a thin stroke can't stand in for this one.
 */
function strayOf(pts: readonly Pt[], from: number, to: number, piece: Piece): number {
  const on = piece.kind === 'line' ? [] : pointsOn(piece, 0.7);
  let worst = 0;
  for (let k = from + 1; k < to; k++) {
    const p = pts[k]!;
    let near = Infinity;
    if (piece.kind === 'line') {
      const d = sub(piece.b, piece.a);
      const l2 = dot(d, d);
      near = dist(p, l2 > 0 ? along(piece.a, d, Math.min(1, Math.max(0, dot(sub(p, piece.a), d) / l2))) : piece.a);
    } else {
      const mid = ((k - from) / (to - from)) * (on.length - 1);
      const reach = 4 + on.length * 0.1;
      for (let j = Math.max(0, Math.floor(mid - reach)); j <= Math.min(on.length - 1, mid + reach); j++) near = Math.min(near, dist(p, on[j]!));
    }
    worst = Math.max(worst, near);
  }
  return worst;
}

/** Follow points from..to with as few lines and curves as stay within `most` of them, from a to b. */
function follow(pts: readonly Pt[], from: number, to: number, a: Pt, b: Pt, most: number): Piece[] {
  const line: Piece = { kind: 'line', a, b };
  if (dist(a, b) < 1e-6) return [];
  if (to - from < 3 || strayOf(pts, from, to, line) <= most) return [line];
  if (to - from >= 6) {
    const step = Math.min(4, Math.floor((to - from) / 3));
    const h = curveOf(pts, from, to, a, b, unit(sub(pts[from + step]!, a)), unit(sub(b, pts[to - step]!)), 60);
    const curve: Piece = { kind: 'bezier', a, c1: h.c1, c2: h.c2, b };
    if (strayOf(pts, from, to, curve) <= most) return [curve];
  }
  const d = unit(sub(b, a));
  let at = from + 1;
  for (let k = from + 1; k < to; k++) if (Math.abs(cross(sub(pts[k]!, a), d)) > Math.abs(cross(sub(pts[at]!, a), d))) at = k;
  return [...follow(pts, from, at, a, pts[at]!, most), ...follow(pts, at, to, pts[at]!, b, most)];
}

/** Join the chosen shapes end to end and write them out as pieces. */
function assemble(shapes: Shape[], closed: boolean, hard: (i: number) => boolean, opt: FitOptions): Piece[] {
  settleArcs(shapes, closed, hard, opt.tolerance);
  const n = shapes.length;
  const spot = (i: number): Pt => {
    // Shape i starts here. At a corner that is the corner; elsewhere the smoothed outline.
    const s = i < n ? shapes[i]! : shapes[n - 1]!;
    const at = i < n ? s.from : s.to;
    return hard(i % n) || (!closed && (i === 0 || i === n)) ? s.run.pts[at]! : headingIn(s.run, at, opt.tolerance).p;
  };
  const starts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    if (i === n && closed) starts.push(starts[0]!);
    else if (!closed && (i === 0 || i === n)) {
      const s = shapes[i === 0 ? 0 : n - 1]!;
      const p = spot(i);
      starts.push(s.line ? footOn(s.line, p) : s.circle ? onCircle(s.circle, p) : p);
    } else {
      const before = shapes[(i - 1 + n) % n]!;
      starts.push(n === 1 ? spot(i) : joint(before, shapes[i]!, spot(i), hard(i) ? 0.4 + 1.5 * opt.tolerance : 1.5 + 3 * opt.tolerance + opt.blur));
    }
  }
  const pieces: Piece[] = [];
  // Joining moves the ends of pieces, which can tilt a line or swell a short arc. One that no longer follows
  // its outline is fitted again.
  const most = 0.35 + 1.5 * opt.tolerance;
  const add = (s: Shape, p: Exclude<Piece, { kind: 'circle' }>) => {
    // Smooth joints slide along the outline, so start from the points the piece's ends are now next to.
    const { pts } = s.run;
    const beside = (at: number, q: Pt) => {
      for (const by of [1, -1]) while (pts[at + by] && dist(pts[at + by]!, q) < dist(pts[at]!, q)) at += by;
      return at;
    };
    const from = beside(s.from, p.a);
    const to = beside(s.to, p.b);
    if (from >= to || strayOf(pts, from, to, p) <= most) pieces.push(p);
    else pieces.push(...follow(pts, from, to, p.a, p.b, most));
  };
  shapes.forEach((s, i) => {
    const a = starts[i]!;
    const b = starts[i + 1]!;
    if (s.kind === 'line') {
      if (dist(a, b) > 1e-6) add(s, { kind: 'line', a, b });
      return;
    }
    if (s.circle && s.turn && dist(a, b) > 1e-6) {
      // Put the centre exactly as far from one end as from the other.
      const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const d = unit(sub(b, a));
      const normal: Pt = [-d[1], d[0]];
      const center = along(mid, normal, dot(sub(s.circle.c, mid), normal));
      add(s, { kind: 'arc', a, b, center, turn: s.turn });
      return;
    }
    if (dist(a, b) < 1e-6 && n > 1) return;
    const headingFor = (at: number, end: 'from' | 'to', p: Pt): Pt => {
      const own = headingIn(s.run, s[end], opt.tolerance).d;
      if (hard(at % n) || (!closed && (at === 0 || at === n))) return own;
      const other = shapes[(end === 'from' ? i - 1 + n : i + 1) % n]!;
      const theirs = other.line ? other.line.d : other.circle && other.turn ? headingOnCircle(other.circle, other.turn, p) : own;
      return dot(own, theirs) > Math.cos(25 * DEG) ? theirs : own;
    };
    const h = curveOf(s.run.pts, s.from, s.to, a, b, headingFor(i, 'from', a), headingFor(i + 1, 'to', b), 60);
    add(s, { kind: 'bezier', a, c1: h.c1, c2: h.c2, b });
  });
  return pieces;
}

interface Corner {
  /** Where the corner is along the points. */
  readonly i: number;
  /** Where the two sides really meet. */
  readonly p: Pt;
}

/** Points this close to a corner are rounded off by the picture and say nothing about its sides. */
const gapFor = (blur: number) => Math.max(1, Math.round(0.5 + 1.6 * blur));

function findCorners(pts: readonly Pt[], closed: boolean, opt: FitOptions): Corner[] {
  if (opt.corner >= 180) return [];
  const n = pts.length;
  const gap = gapFor(opt.blur);
  const turnAt = (i: number, side: number): { turn: number; p: Pt | null } | null => {
    const from = i - gap - side;
    const to = i + gap + side;
    if (!closed && (from < 0 || to >= n)) return null;
    const win: Pt[] = [];
    for (let k = from; k <= to; k++) win.push(pts[((k % n) + n) % n]!);
    const a = lineThrough(win, 0, side);
    const b = lineThrough(win, win.length - 1 - side, win.length - 1);
    return { turn: Math.abs(Math.atan2(cross(a.d, b.d), dot(a.d, b.d))), p: meet(a, b) };
  };
  // A long look shrugs off roughness; a short one catches corners on small detail in clean pictures.
  const long = Math.round(4 + 5 * opt.tolerance);
  const sides = opt.tolerance <= 0.6 ? [long, 3] : [long];
  const found = new Map<number, { turn: number; p: Pt }>();
  for (const side of sides) {
    if (closed && n < 2 * (gap + side) + 2) continue;
    const turns = Array.from({ length: n }, (_, i) => turnAt(i, side));
    const need = (side === 3 ? Math.max(opt.corner, 50) : opt.corner) * DEG;
    turns.forEach((t, i) => {
      if (!t || !t.p || t.turn < need) return;
      const w = gap + Math.ceil(side / 2);
      for (let k = -w; k <= w; k++) {
        const j = closed ? (((i + k) % n) + n) % n : i + k;
        const o = turns[j];
        if (o && (o.turn > t.turn + 1e-9 || (Math.abs(o.turn - t.turn) <= 1e-9 && k < 0))) return;
      }
      // Along an arc, looking further finds more turn; at a corner the turn is all in one place.
      if (t.turn < 75 * DEG && (!closed || n >= 2 * (gap + 2 * side) + 2)) {
        const wider = turnAt(i, 2 * side);
        const calm = turnAt(i, Math.max(2, Math.round(side / 2)));
        if (wider && calm && wider.turn > 1.3 * t.turn && calm.turn < 0.85 * t.turn) return;
      }
      // A small round corner also turns quickly, but stops well short of where its sides would meet.
      // How far short a truly sharp one stops follows from the picture's softness and the angle.
      const half = Math.max(0.06, (Math.PI - t.turn) / 2);
      const short = (0.7 * opt.blur) / Math.tan(half);
      let near = Infinity;
      let tip = pts[i]!;
      for (let k = -gap; k <= gap; k++) {
        const q = pts[(((i + k) % n) + n) % n]!;
        const d = dist(q, t.p);
        if (d < near) [near, tip] = [d, q];
      }
      let p = t.p;
      if (near > Math.min(1.5 * short + 0.65, 2 + opt.blur)) {
        // Blunt. When it is blunter than a pixel or so it is round; otherwise the corner is where the ink ends.
        const radius = (near - short) / (1 / Math.sin(half) - 1);
        if (radius > 0.8 + opt.blur) return;
        p = tip;
      }
      // Seen already by the longer look?
      for (const k of found.keys()) {
        const d = Math.abs(k - i);
        if (Math.min(d, closed ? n - d : d) <= gap + 1) return;
      }
      found.set(i, { turn: t.turn, p });
    });
  }
  return [...found].sort((a, b) => a[0] - b[0]).map(([i, c]) => ({ i, p: c.p }));
}

/** The largest and typical stray of points from a circle. */
function roundness(pts: readonly Pt[], c: Circle) {
  let max = 0;
  let sum = 0;
  for (const p of pts) {
    const off = Math.abs(dist(p, c.c) - c.r);
    max = Math.max(max, off);
    sum += off * off;
  }
  return { max, rms: Math.sqrt(sum / pts.length) };
}

/** Fit a closed outline, or an open line when `closed` is false. Points must be evenly spaced, about a pixel apart. */
export function fitPieces(line: Polyline, closed: boolean, opt: FitOptions): Piece[] {
  const pts: Pt[] = Array.from(line.xs, (x, i) => [x, line.ys[i]!] as const);
  const n = pts.length;
  if (closed) {
    const circle = circleOf(pts, 0, n - 1, 1);
    if (circle) {
      const { max, rms } = roundness(pts, circle);
      if (rms < opt.tolerance && max < 3 * opt.tolerance && rms < 0.05 * circle.r) return [{ kind: 'circle', center: circle.c, r: circle.r }];
    }
  }
  const corners = findCorners(pts, closed, opt);
  const gap = gapFor(opt.blur);

  if (closed && corners.length === 0) {
    // No corner to start from: find a good place to cut the loop first, then fit it from there.
    const w = 2 * reach(opt.tolerance);
    const loop = (start: number): Run => {
      const wrapped: Pt[] = [];
      for (let k = -w; k <= n + w; k++) wrapped.push(pts[(((start + k) % n) + n) % n]!);
      return { pts: wrapped, lead: w, last: w + n, closed: true };
    };
    const first = choose(loop(0), opt.tolerance);
    let start = 0;
    if (first.length > 1) start = first[Math.floor(first.length / 2)]!.from - w;
    const run = loop(start);
    const picked = first.length > 1 ? choose(run, opt.tolerance) : first;
    return assemble(shapesOf(run, picked, opt), true, () => false, opt);
  }

  // Between corners: the corner itself, then the outline once it is clear of the rounding.
  const shapes: Shape[] = [];
  const hardAt = new Set<number>();
  const between = (from: number, a: Pt | null, to: number, b: Pt | null) => {
    const run: Pt[] = a ? [a] : [];
    const room = to - from;
    const g = Math.min(gap, Math.floor((room - 1) / 2));
    for (let k = from + (a ? Math.max(1, g) : 0); k <= to - (b ? Math.max(1, g) : 0); k++) run.push(pts[((k % n) + n) % n]!);
    if (b) run.push(b);
    if (run.length < 2) return;
    const r: Run = { pts: run, lead: 0, last: run.length - 1, closed: false };
    hardAt.add(shapes.length);
    shapes.push(...shapesOf(r, choose(r, opt.tolerance), opt));
  };
  if (closed) corners.forEach((c, k) => {
    const next = corners[(k + 1) % corners.length]!;
    between(c.i, c.p, next.i + (k === corners.length - 1 ? n : 0), next.p);
  });
  else {
    let from = 0;
    let a: Pt | null = null;
    for (const c of corners) {
      between(from, a, c.i, c.p);
      from = c.i;
      a = c.p;
    }
    between(from, a, n - 1, null);
  }
  return assemble(shapes, closed, (i) => hardAt.has(i), opt);
}

/** Points along a piece, close enough together to measure or draw it. Includes both ends. */
export function pointsOn(p: Piece, step = 1): Pt[] {
  if (p.kind === 'line') return [p.a, p.b];
  const out: Pt[] = [];
  if (p.kind === 'circle') {
    const n = Math.max(16, Math.ceil((2 * Math.PI * p.r) / step));
    for (let i = 0; i <= n; i++) out.push([p.center[0] + p.r * Math.cos((2 * Math.PI * i) / n), p.center[1] + p.r * Math.sin((2 * Math.PI * i) / n)]);
    return out;
  }
  if (p.kind === 'arc') {
    const r = dist(p.a, p.center);
    const a0 = Math.atan2(p.a[1] - p.center[1], p.a[0] - p.center[0]);
    const sweep = arcSweep(p);
    const n = Math.max(4, Math.ceil((Math.abs(sweep) * r) / step));
    for (let i = 0; i <= n; i++) out.push([p.center[0] + r * Math.cos(a0 + (sweep * i) / n), p.center[1] + r * Math.sin(a0 + (sweep * i) / n)]);
    return out;
  }
  const n = Math.max(6, Math.ceil((dist(p.a, p.c1) + dist(p.c1, p.c2) + dist(p.c2, p.b)) / step));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    const k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t] as const;
    out.push([k[0] * p.a[0] + k[1] * p.c1[0] + k[2] * p.c2[0] + k[3] * p.b[0], k[0] * p.a[1] + k[1] * p.c1[1] + k[2] * p.c2[1] + k[3] * p.b[1]]);
  }
  return out;
}

/** Signed angle an arc turns through, from a to b. */
export function arcSweep(p: Extract<Piece, { kind: 'arc' }>): number {
  const u = sub(p.a, p.center);
  const v = sub(p.b, p.center);
  let s = Math.atan2(cross(u, v), dot(u, v));
  if (p.turn === 1 && s <= 0) s += 2 * Math.PI;
  if (p.turn === -1 && s >= 0) s -= 2 * Math.PI;
  return s;
}
