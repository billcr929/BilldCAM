// Closed outlines made of lines and cubic Béziers, and the clean-up that makes
// them fit to cut.
//
// Fonts are drawn for the screen, where shapes may overlap: a script font's
// letters run into each other, and many letters are themselves built from
// overlapping parts. A bit following those lines would cut across the middle
// of a stroke, so cleanOutlines() joins everything that overlaps into one
// outline.
//
// How: Clipper2 works out which parts of which curves are on the outside,
// using short straight pieces. Each stretch it keeps is then traced back to
// the curve it came from and cut from the real curve, with the ends placed
// where the real curves cross. So the result is still true curves with few
// nodes, and an outline that overlaps nothing comes back unchanged.

import { ClipType, Clipper64, FillRule, type Path64, type Paths64 } from 'clipper2-ts';
import { bezierAt, cross, dist, distToSegment, dot, lerp, sub, type Box, type Vec } from '../core/geometry';

export type Seg =
  | { readonly kind: 'line'; readonly a: Vec; readonly b: Vec }
  | { readonly kind: 'bezier'; readonly a: Vec; readonly c1: Vec; readonly c2: Vec; readonly b: Vec };

/** A closed outline: each piece starts exactly where the one before ends. */
export type Contour = readonly Seg[];

export const segAt = (s: Seg, t: number): Vec => (t === 0 ? s.a : t === 1 ? s.b : s.kind === 'line' ? lerp(s.a, s.b, t) : bezierAt(s.a, s.c1, s.c2, s.b, t));

function slopeAt(s: Seg, t: number): Vec {
  if (s.kind === 'line') return sub(s.b, s.a);
  const u = 1 - t;
  const [k0, k1, k2] = [3 * u * u, 6 * u * t, 3 * t * t];
  const [d0, d1, d2] = [sub(s.c1, s.a), sub(s.c2, s.c1), sub(s.b, s.c2)];
  return [k0 * d0[0] + k1 * d1[0] + k2 * d2[0], k0 * d0[1] + k1 * d1[1] + k2 * d2[1]];
}

/** Where to split a piece so straight lines between the splits stay within `tol` of it. */
function steps(s: Seg, tol: number): number {
  if (s.kind === 'line') return 1;
  const bend = Math.max(
    Math.hypot(s.a[0] - 2 * s.c1[0] + s.c2[0], s.a[1] - 2 * s.c1[1] + s.c2[1]),
    Math.hypot(s.c1[0] - 2 * s.c2[0] + s.b[0], s.c1[1] - 2 * s.c2[1] + s.b[1]),
  );
  return Math.max(1, Math.ceil(Math.sqrt((0.75 * bend) / tol)));
}

/** An outline as a chain of points within `tol` mm of it. The last point is not a repeat of the first. */
export function contourPoints(c: Contour, tol: number): Vec[] {
  const out: Vec[] = [];
  for (const s of c) {
    const n = steps(s, tol);
    for (let i = 0; i < n; i++) out.push(segAt(s, i / n));
  }
  return out;
}

/** The part of a piece from t0 to t1; backwards when t1 < t0. */
function part(s: Seg, t0: number, t1: number, a: Vec, b: Vec): Seg {
  if (s.kind === 'line') return { kind: 'line', a, b };
  const k = (t1 - t0) / 3;
  const [d0, d1] = [slopeAt(s, t0), slopeAt(s, t1)];
  // Handles follow the ends, which may have been nudged to meet a neighbour exactly.
  return { kind: 'bezier', a, c1: [a[0] + d0[0] * k, a[1] + d0[1] * k], c2: [b[0] - d1[0] * k, b[1] - d1[1] * k], b };
}

/** The smallest box round the outlines, curves included. Null when there are none. */
export function contourBounds(contours: readonly Contour[]): Box | null {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  const add = ([x, y]: Vec) => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  };
  for (const c of contours)
    for (const s of c) {
      add(s.a);
      add(s.b);
      if (s.kind === 'line') continue;
      for (const k of [0, 1] as const) {
        // Turning points: where the slope a·t² + b·t + c along this axis is zero.
        const [d0, d1, d2] = [s.c1[k] - s.a[k], s.c2[k] - s.c1[k], s.b[k] - s.c2[k]];
        const [a, b, e] = [d0 - 2 * d1 + d2, 2 * (d1 - d0), d0];
        const root = Math.sqrt(Math.max(0, b * b - 4 * a * e));
        const q = -(b + (b < 0 ? -root : root)) / 2;
        for (const t of [q / a, e / q]) if (t > 0 && t < 1) add(segAt(s, t));
      }
    }
  return minX <= maxX ? { minX, minY, maxX, maxY } : null;
}

/** Drop pieces with no length, turn straight curves into lines, and make one line of several in a row. */
export function tidy(c: Contour, eps: number): Contour {
  const out: Seg[] = [];
  const push = (s: Seg) => {
    const p = out[out.length - 1];
    if (p?.kind === 'line' && s.kind === 'line' && distToSegment(p.b, p.a, s.b) <= eps && dot(sub(p.b, p.a), sub(s.b, p.b)) > 0) {
      out[out.length - 1] = { kind: 'line', a: p.a, b: s.b };
    } else out.push(s);
  };
  let from: Vec | null = null;
  for (const s of c) {
    const a: Vec = from ?? s.a;
    if (dist(a, s.b) <= eps && (s.kind === 'line' || (dist(a, s.c1) <= eps && dist(a, s.c2) <= eps))) {
      from = a; // too short to keep: the next piece starts here instead
      continue;
    }
    from = null;
    if (s.kind === 'line') push({ kind: 'line', a, b: s.b });
    else {
      const chord = sub(s.b, a);
      const along = [dot(sub(s.c1, a), chord), dot(sub(s.c2, a), chord), dot(chord, chord)] as const;
      const straight =
        distToSegment(s.c1, a, s.b) <= eps && distToSegment(s.c2, a, s.b) <= eps && along[0] >= 0 && along[1] >= along[0] && along[2] >= along[1];
      push(straight ? { kind: 'line', a, b: s.b } : { ...s, a });
    }
  }
  if (from && out.length) out[out.length - 1] = { ...out[out.length - 1]!, b: out[0]!.a };
  // The start may sit in the middle of a straight side.
  if (out.length > 2) {
    const [first, last] = [out[0]!, out[out.length - 1]!];
    if (first.kind === 'line' && last.kind === 'line') {
      out.shift();
      const n = out.length;
      push(first);
      if (out.length > n) out.unshift(out.pop()!);
      else out[out.length - 1] = { ...out[out.length - 1]!, b: out[0]!.a };
    }
  }
  return out;
}

/** Outlines smaller than this (mm²) are left out: specks no bit can cut. */
export const MIN_AREA = 1e-3;
/** Clipper units per mm: 0.1 micrometre, unless the text is huge. */
const FINE = 1e4;
/** How far (in Clipper units) rounding can put a point off the line it is on. */
const NEAR = 3;

/** A piece of one of the outlines being joined. Compared by identity. */
interface Source {
  readonly seg: Seg;
}

/** A stretch of a source piece, on the way from t0 to t1. */
interface Stretch {
  readonly src: Source;
  readonly t0: number;
  readonly t1: number;
}

/** Finds which source pieces pass through a point. */
class Tracer {
  private readonly cells = new Map<number, number[]>();
  private readonly edges: { src: Source; t0: number; t1: number; a: Vec; b: Vec }[] = [];
  private readonly cell: number;

  constructor(extent: number) {
    this.cell = Math.max(extent / 256, 4 * NEAR);
  }

  private key(cx: number, cy: number) {
    return cx * 67108864 + cy;
  }

  add(src: Source, t0: number, t1: number, a: Vec, b: Vec) {
    const i = this.edges.push({ src, t0, t1, a, b }) - 1;
    const n = Math.ceil((2 * dist(a, b)) / this.cell);
    let last = NaN;
    for (let k = 0; k <= n; k++) {
      const p = lerp(a, b, n ? k / n : 0);
      const key = this.key(Math.floor(p[0] / this.cell), Math.floor(p[1] / this.cell));
      if (key === last) continue;
      last = key;
      const list = this.cells.get(key);
      if (list) list.push(i);
      else this.cells.set(key, [i]);
    }
  }

  /** Every source piece within NEAR of p, with where on it (t) and how far off. */
  at(p: Vec): { src: Source; t: number; d: number }[] {
    const out: { src: Source; t: number; d: number }[] = [];
    const seen = new Set<number>();
    const [cx, cy] = [Math.floor(p[0] / this.cell), Math.floor(p[1] / this.cell)];
    for (let x = cx - 1; x <= cx + 1; x++)
      for (let y = cy - 1; y <= cy + 1; y++)
        for (const i of this.cells.get(this.key(x, y)) ?? []) {
          if (seen.has(i)) continue;
          seen.add(i);
          const e = this.edges[i]!;
          const d = distToSegment(p, e.a, e.b);
          if (d > NEAR) continue;
          const ab = sub(e.b, e.a);
          const k = Math.max(0, Math.min(1, dot(sub(p, e.a), ab) / dot(ab, ab)));
          out.push({ src: e.src, t: e.t0 + (e.t1 - e.t0) * k, d });
        }
    return out;
  }
}

/** The piece that runs from u to v, going on along the one before if it can. */
function trace(tracer: Tracer, u: Vec, v: Vec, prev: Stretch | null): Stretch | null {
  const [from, mid, to] = [tracer.at(u), tracer.at(lerp(u, v, 0.5)), tracer.at(v)];
  let best: Stretch | null = null;
  let bestScore = Infinity;
  for (const p of from)
    for (const q of to) {
      if (q.src !== p.src || q.t === p.t) continue;
      const m = mid.find((x) => x.src === p.src && (x.t - p.t) * (q.t - x.t) > 0);
      if (!m) continue;
      const goesOn = prev?.src === p.src && Math.abs(prev.t1 - p.t) < 1e-3 && prev.t1 > prev.t0 === q.t > p.t;
      // Of two that lie on top of each other, take the closer; a tie goes to the first drawn.
      const score = (goesOn ? 0 : 10 * NEAR) + p.d + q.d + m.d + Math.abs(q.t - p.t);
      if (score < bestScore) {
        bestScore = score;
        best = { src: p.src, t0: p.t, t1: q.t };
      }
    }
  return best;
}

/** Where two pieces cross, starting the search at tp and tq. */
function crossing(p: Seg, tp: number, q: Seg, tq: number, reach: number): { t: number; s: number; at: Vec } | null {
  const start = segAt(p, tp);
  let [t, s] = [tp, tq];
  for (let i = 0; i < 20; i++) {
    const gap = sub(segAt(q, s), segAt(p, t));
    if (Math.hypot(gap[0], gap[1]) < 1e-11 * (1 + Math.abs(start[0]) + Math.abs(start[1]))) break;
    const [dp, dq] = [slopeAt(p, t), slopeAt(q, s)];
    const det = cross(dp, dq);
    if (Math.abs(det) < 1e-9 * Math.hypot(...dp) * Math.hypot(...dq)) return null;
    t += cross(gap, dq) / det;
    s += cross(gap, dp) / det;
    if (!(t > -0.1 && t < 1.1 && s > -0.1 && s < 1.1)) return null;
  }
  const at = segAt(p, t);
  if (dist(at, segAt(q, s)) > 1e-7 || dist(at, start) > reach) return null;
  return t >= 0 && t <= 1 && s >= 0 && s <= 1 ? { t, s, at } : null;
}

/**
 * Join outlines that overlap, keeping true curves. What is inside follows the
 * rule fonts use (non-zero winding). Outer outlines come back counter-clockwise
 * and holes clockwise. `tol` (mm) is the smallest gap or overlap that is sure to be seen.
 */
export function cleanOutlines(contours: readonly Contour[], tol: number): Contour[] {
  const box = contourBounds(contours);
  if (!box) return [];
  const extent = Math.max(box.maxX - box.minX, box.maxY - box.minY);
  const scale = Math.min(FINE, 5e8 / extent);
  const toUnits = ([x, y]: Vec): Vec => [Math.round((x - box.minX) * scale), Math.round((y - box.minY) * scale)];
  const toMm = ([x, y]: Vec): Vec => [x / scale + box.minX, y / scale + box.minY];
  const eps = NEAR / scale;

  const tracer = new Tracer(extent * scale);
  const paths: Paths64 = [];
  contours.forEach((raw) => {
    const c = tidy(raw, eps);
    const path: Path64 = [];
    c.forEach((seg) => {
      const src: Source = { seg };
      const n = steps(seg, tol);
      let a = toUnits(seg.a);
      let ta = 0;
      for (let i = 1; i <= n; i++) {
        const b = toUnits(segAt(seg, i / n));
        if (a[0] === b[0] && a[1] === b[1]) continue;
        path.push({ x: a[0], y: a[1] });
        tracer.add(src, ta, i / n, a, b);
        a = b;
        ta = i / n;
      }
    });
    paths.push(path);
  });

  const clipper = new Clipper64();
  clipper.preserveCollinear = true;
  clipper.addSubject(paths);
  const joined: Paths64 = [];
  clipper.execute(ClipType.Union, FillRule.NonZero, joined);
  return joined.map((path) => rebuild(path, tracer, toMm, eps, 20 * tol)).filter((c) => Math.abs(contourArea(c)) >= MIN_AREA);
}

/** One outline from Clipper, put back together from the real curves. */
function rebuild(path: Path64, tracer: Tracer, toMm: (p: Vec) => Vec, eps: number, reach: number): Contour {
  const pts = path.map((p): Vec => [p.x, p.y]);
  let runs: Stretch[] = [];
  let prev: Stretch | null = null;
  const goesOn = (p: Stretch, q: Stretch) => p.src === q.src && Math.abs(p.t1 - q.t0) < 1e-3 && p.t1 > p.t0 === q.t1 > q.t0;
  pts.forEach((u, i) => {
    const v = pts[(i + 1) % pts.length]!;
    let s = trace(tracer, u, v, prev);
    if (!s) {
      // Crumbs from rounding are left out; the pieces either side are made to meet.
      if (dist(u, v) <= 4 * NEAR) return;
      s = { src: { seg: { kind: 'line', a: toMm(u), b: toMm(v) } }, t0: 0, t1: 1 };
    }
    if (prev && goesOn(prev, s)) runs[runs.length - 1] = s = { ...s, t0: prev.t0 };
    else runs.push(s);
    prev = s;
  });
  if (runs.length > 1 && goesOn(runs[runs.length - 1]!, runs[0]!)) {
    const last = runs.pop()!;
    runs[0] = { ...runs[0]!, t0: last.t0 };
  }

  // Ends that rounding left just short of the end of their piece go all the way.
  const snap = ({ seg }: Source, t: number) => (t < 0.5 ? (dist(segAt(seg, t), seg.a) <= eps ? 0 : t) : dist(segAt(seg, t), seg.b) <= eps ? 1 : t);
  runs = runs.map((r) => ({ ...r, t0: snap(r.src, r.t0), t1: snap(r.src, r.t1) })).filter((r) => r.t0 !== r.t1);

  const joints = runs.map((q, i) => {
    const p = runs[(i - 1 + runs.length) % runs.length]!;
    return joint(p, q, reach);
  });
  const out = runs.map((r, i): Seg => {
    const [from, to] = [joints[i]!, joints[(i + 1) % runs.length]!];
    const { seg } = r.src;
    if (from.next === 0 && to.prev === 1) return { ...seg, a: from.at, b: to.at };
    return part(seg, from.next, to.prev, from.at, to.at);
  });
  return tidy(out, eps);
}

/** Where stretch p hands over to stretch q: the point, and its place on each. */
function joint(p: Stretch, q: Stretch, reach: number): { at: Vec; prev: number; next: number } {
  const [a, b] = [segAt(p.src.seg, p.t1), segAt(q.src.seg, q.t0)];
  const atEnds = (p.t1 === 0 || p.t1 === 1) && (q.t0 === 0 || q.t0 === 1);
  if (!atEnds) {
    const c = crossing(p.src.seg, p.t1, q.src.seg, q.t0, reach);
    // The crossing must leave something of both stretches.
    if (c && (c.t - p.t0) * (p.t1 - p.t0) > 0 && (q.t1 - c.s) * (q.t1 - q.t0) > 0) return { at: c.at, prev: c.t, next: c.s };
  }
  return { at: a[0] === b[0] && a[1] === b[1] ? a : lerp(a, b, 0.5), prev: p.t1, next: q.t0 };
}

/** Exact area inside an outline, mm²: positive when it runs counter-clockwise. */
export function contourArea(c: Contour): number {
  let sum = 0;
  for (const s of c) {
    if (s.kind === 'line') sum += cross(s.a, s.b) / 2;
    else
      sum +=
        (6 * cross(s.a, s.c1) + 3 * cross(s.a, s.c2) + cross(s.a, s.b) + 3 * cross(s.c1, s.c2) + 3 * cross(s.c1, s.b) + 6 * cross(s.c2, s.b)) / 20;
  }
  return sum;
}
