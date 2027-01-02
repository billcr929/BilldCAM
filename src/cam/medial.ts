// The centre lines of an area, for V-carving. A V-bit running along them, as
// deep as each point's distance to the nearest edge allows, touches both walls
// at once and so cuts the area exactly to its outline.
//
// How: put sample points on the outline, close together where the area is
// narrow, and take their Voronoi diagram (from a Delaunay triangulation). Its
// inner edges run close to the centre lines. Each point is then moved until it
// is exactly the same distance from the outline on both sides, so the answer
// doesn't depend on how the outline was sampled. Every radius reported is the
// true distance to the outline, so a bit following them can't cut past it.
//
// Units here are mm.

import Delaunator from 'delaunator';
import type { Paths64 } from 'clipper2-ts';
import { SCALE } from '../core/solid';

export interface AxisPoint {
  readonly x: number;
  readonly y: number;
  /** Distance to the nearest edge, mm. */
  readonly r: number;
}

/** Points and the straight pieces that join them. A lone point is a round area cut by one plunge. */
export interface Axis {
  readonly points: readonly AxisPoint[];
  readonly links: readonly (readonly [number, number])[];
}

export interface AxisOptions {
  /** Leave out parts wider than this: points further than this from the edge. */
  readonly rMax?: number;
  /** Leave out side branches that would add less than this to the cut, mm. */
  readonly tol?: number;
}

/**
 * Curves reach us as short straight pieces within 0.005 mm of the true curve,
 * and each joint is a tiny corner. Branches into those add less than this, mm.
 */
const BRANCH_TOL = 0.012;
/** Largest gap between a straight link and the true centre line, mm. */
const LINK_TOL = 0.001;
/** Points closer than this are one point, mm. */
const SAME = 1e-3;
/** First sample either side of a corner, mm. */
const CORNER_STEP = 0.05;
/** Samples are never closer than this, mm. */
const MIN_STEP = 0.005;

interface Seg {
  readonly ax: number;
  readonly ay: number;
  readonly dx: number;
  readonly dy: number;
  /** The far end's y exactly as its neighbour has it, so a height is never between two edges that meet. */
  readonly by: number;
  readonly len: number;
}

/** Distance from (x, y) to a segment, and the direction pointing away from it. */
function away(s: Seg, x: number, y: number): { d: number; ux: number; uy: number } {
  const t = Math.max(0, Math.min(1, ((x - s.ax) * s.dx + (y - s.ay) * s.dy) / (s.len * s.len)));
  const vx = x - s.ax - s.dx * t;
  const vy = y - s.ay - s.dy * t;
  const d = Math.hypot(vx, vy);
  return d > 1e-12 ? { d, ux: vx / d, uy: vy / d } : { d, ux: 0, uy: 0 };
}

/** Answers "how far to the outline" and "inside or not" quickly. */
export class Outline {
  readonly segs: Seg[] = [];
  /** For each loop, the index of its first segment and how many it has. */
  readonly loops: { first: number; count: number }[] = [];
  private readonly x0: number;
  private readonly y0: number;
  private readonly cell: number;
  private readonly nx: number;
  private readonly ny: number;
  private readonly cells: number[][];
  private readonly rows: number[][];

  constructor(region: Paths64) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const path of region) {
      const pts = path.filter((p, i) => {
        const q = path[(i + 1) % path.length]!;
        return p.x !== q.x || p.y !== q.y;
      });
      if (pts.length < 3) continue;
      const first = this.segs.length;
      pts.forEach((p, i) => {
        const q = pts[(i + 1) % pts.length]!;
        const ax = p.x / SCALE;
        const ay = p.y / SCALE;
        const dx = q.x / SCALE - ax;
        const dy = q.y / SCALE - ay;
        this.segs.push({ ax, ay, dx, dy, by: q.y / SCALE, len: Math.hypot(dx, dy) });
        minX = Math.min(minX, ax);
        minY = Math.min(minY, ay);
        maxX = Math.max(maxX, ax);
        maxY = Math.max(maxY, ay);
      });
      this.loops.push({ first, count: pts.length });
    }
    if (!this.segs.length) minX = minY = maxX = maxY = 0;
    const size = Math.max(maxX - minX, maxY - minY, 1e-3);
    this.cell = size / Math.min(200, Math.max(8, Math.ceil(Math.sqrt(this.segs.length) * 2)));
    this.x0 = minX;
    this.y0 = minY;
    this.nx = Math.floor((maxX - minX) / this.cell) + 1;
    this.ny = Math.floor((maxY - minY) / this.cell) + 1;
    this.cells = Array.from({ length: this.nx * this.ny }, () => []);
    this.rows = Array.from({ length: this.ny }, () => []);
    const reach = this.cell * 0.7072;
    this.segs.forEach((s, k) => {
      const [i0, i1] = [this.col(Math.min(s.ax, s.ax + s.dx)), this.col(Math.max(s.ax, s.ax + s.dx))];
      const [j0, j1] = [this.row(Math.min(s.ay, s.by)), this.row(Math.max(s.ay, s.by))];
      for (let j = j0; j <= j1; j++) {
        this.rows[j]!.push(k);
        for (let i = i0; i <= i1; i++) {
          if (away(s, this.x0 + (i + 0.5) * this.cell, this.y0 + (j + 0.5) * this.cell).d <= reach) this.cells[j * this.nx + i]!.push(k);
        }
      }
    });
  }

  private col(x: number) {
    return Math.max(0, Math.min(this.nx - 1, Math.floor((x - this.x0) / this.cell)));
  }

  private row(y: number) {
    return Math.max(0, Math.min(this.ny - 1, Math.floor((y - this.y0) / this.cell)));
  }

  /** Distance to the nearest edge, leaving out any that `skip` names. */
  distance(x: number, y: number, skip?: (seg: number) => boolean): number {
    const ci = this.col(x);
    const cj = this.row(y);
    let best = Infinity;
    let most = Infinity;
    const look = (i: number, j: number) => {
      if (i < 0 || j < 0 || i >= this.nx || j >= this.ny) return;
      for (const k of this.cells[j * this.nx + i]!) {
        if (skip?.(k)) continue;
        // The same sum as in `away`, written out: this is asked millions of times for one drawing.
        const s = this.segs[k]!;
        const t = Math.max(0, Math.min(1, ((x - s.ax) * s.dx + (y - s.ay) * s.dy) / (s.len * s.len)));
        const vx = x - s.ax - s.dx * t;
        const vy = y - s.ay - s.dy * t;
        if (vx * vx + vy * vy > most) continue;
        const d = Math.hypot(vx, vy);
        if (d < best) {
          best = d;
          // A hair over, as squares round differently.
          most = d * d * (1 + 1e-9);
        }
      }
    };
    // How far the point sits inside its own cell; negative when outside the grid, which only makes the search stop later.
    const inX = Math.min(x - (this.x0 + ci * this.cell), this.x0 + (ci + 1) * this.cell - x);
    const inY = Math.min(y - (this.y0 + cj * this.cell), this.y0 + (cj + 1) * this.cell - y);
    const slack = Math.min(inX, inY);
    const last = Math.max(this.nx, this.ny);
    for (let ring = 0; ring <= last; ring++) {
      if (ring === 0) look(ci, cj);
      else {
        for (let i = ci - ring; i <= ci + ring; i++) {
          look(i, cj - ring);
          look(i, cj + ring);
        }
        for (let j = cj - ring + 1; j < cj + ring; j++) {
          look(ci - ring, j);
          look(ci + ring, j);
        }
      }
      if (best <= ring * this.cell + slack) break;
    }
    return best;
  }

  inside(x: number, y: number): boolean {
    if (y < this.y0 || y > this.y0 + this.ny * this.cell) return false;
    let c = false;
    for (const k of this.rows[this.row(y)]!) {
      const s = this.segs[k]!;
      if (s.ay > y !== s.by > y && x < s.ax + (s.dx * (y - s.ay)) / s.dy) c = !c;
    }
    return c;
  }
}

interface Sample {
  readonly x: number;
  readonly y: number;
  /** The edges it sits on: one, or the two that meet at a corner. */
  readonly on: readonly number[];
  /** A corner that points out of the area; centre lines run into these. */
  readonly corner: boolean;
}

/** Points along the outline, loop after loop, with `next` giving each one's follower. */
function sampleOutline(o: Outline): { samples: Sample[]; next: number[] } {
  const samples: Sample[] = [];
  const next: number[] = [];
  for (const { first, count } of o.loops) {
    const start = samples.length;
    const seg = (i: number) => first + ((i + count) % count);
    /** Sine and cosine of the turn from segment i-1 to segment i. */
    const turn = (i: number) => {
      const a = o.segs[seg(i - 1)]!;
      const b = o.segs[seg(i)]!;
      return { sin: (a.dx * b.dy - a.dy * b.dx) / (a.len * b.len), cos: (a.dx * b.dx + a.dy * b.dy) / (a.len * b.len) };
    };
    // Equal first steps on both sides of a corner keep its centre line true.
    const cornerStep = (i: number) => (turn(i).cos > 0.985 ? 0 : Math.min(CORNER_STEP, o.segs[seg(i - 1)]!.len / 3, o.segs[seg(i)]!.len / 3));
    for (let i = 0; i < count; i++) {
      const k = seg(i);
      const s = o.segs[k]!;
      const t = turn(i);
      samples.push({ x: s.ax, y: s.ay, on: [seg(i - 1), k], corner: t.sin > 0.0087 || t.cos < -0.9999 });
      // A neighbour round a real corner counts as another wall; one that nearly carries straight on doesn’t.
      const skipPrev = t.cos > 0.6;
      const skipNext = turn(i + 1).cos > 0.6;
      const skip = (q: number) => q === k || (skipPrev && q === seg(i - 1)) || (skipNext && q === seg(i + 1));
      const put = (u: number) => samples.push({ x: s.ax + (s.dx * u) / s.len, y: s.ay + (s.dy * u) / s.len, on: [k], corner: false });
      const split = (a: number, b: number) => {
        const m = (a + b) / 2;
        const L = b - a;
        if (L < 2 * MIN_STEP) return;
        if (L <= 0.5 * o.distance(s.ax + (s.dx * m) / s.len, s.ay + (s.dy * m) / s.len, skip)) return;
        split(a, m);
        put(m);
        split(m, b);
      };
      const from = cornerStep(i);
      const to = s.len - cornerStep(i + 1);
      if (from > 0) put(from);
      split(from, to);
      if (to < s.len) put(to);
    }
    for (let i = start; i < samples.length; i++) next.push(i + 1 < samples.length ? i + 1 : start);
  }
  return { samples, next };
}

/** Distance to the outline near one sample. */
function near(o: Outline, s: Sample, x: number, y: number) {
  let best = away(o.segs[s.on[0]!]!, x, y);
  if (s.on.length > 1) {
    const b = away(o.segs[s.on[1]!]!, x, y);
    if (b.d < best.d) best = b;
  }
  return best;
}

/** Move a point until it is equally far from the outline at each of the samples. Null if it won't settle. */
function balance(o: Outline, at: readonly Sample[], x: number, y: number): AxisPoint | null {
  const sx = x;
  const sy = y;
  for (let it = 0; it < 12; it++) {
    const n = at.map((s) => near(o, s, x, y));
    // Least-squares Newton step on the differences between neighbours.
    let a = 0;
    let b = 0;
    let c = 0;
    let gx = 0;
    let gy = 0;
    let worst = 0;
    for (let i = 1; i < n.length; i++) {
      const f = n[i]!.d - n[i - 1]!.d;
      const jx = n[i]!.ux - n[i - 1]!.ux;
      const jy = n[i]!.uy - n[i - 1]!.uy;
      worst = Math.max(worst, Math.abs(f));
      a += jx * jx;
      b += jx * jy;
      c += jy * jy;
      gx += jx * f;
      gy += jy * f;
    }
    if (worst < 1e-7) break;
    const damp = 1e-9 * (a + c) + 1e-15;
    a += damp;
    c += damp;
    const det = a * c - b * b;
    if (!(det > 0)) return null;
    x -= (c * gx - b * gy) / det;
    y -= (a * gy - b * gx) / det;
    if (!(Math.hypot(x - sx, y - sy) <= Math.max(n[0]!.d, 0.05))) return null;
  }
  const r = o.distance(x, y);
  // Something else is closer: the samples were not the nearest edges after all.
  const own = Math.max(...at.map((s) => near(o, s, x, y).d));
  return own - r < 1e-3 && o.inside(x, y) ? { x, y, r } : null;
}

const gap = (a: AxisPoint, b: AxisPoint) => Math.hypot(a.x - b.x, a.y - b.y);

/** The centre lines of an area (outer loops counter-clockwise, holes clockwise). */
export function medialAxis(region: Paths64, opt: AxisOptions = {}, o = new Outline(region)): Axis {
  if (!o.segs.length) return { points: [], links: [] };
  const { samples, next } = sampleOutline(o);
  const flat = new Float64Array(samples.length * 2);
  samples.forEach((s, i) => {
    flat[2 * i] = s.x;
    flat[2 * i + 1] = s.y;
  });
  const { triangles, halfedges } = new Delaunator(flat);

  // One centre-line point per triangle whose circle is centred inside the area.
  const pts: AxisPoint[] = [];
  const ofTri = new Int32Array(triangles.length / 3).fill(-1);
  for (let t = 0; t < ofTri.length; t++) {
    const tri = [samples[triangles[3 * t]!]!, samples[triangles[3 * t + 1]!]!, samples[triangles[3 * t + 2]!]!];
    const [A, B, C] = tri as [Sample, Sample, Sample];
    const bx = B.x - A.x;
    const by = B.y - A.y;
    const cx = C.x - A.x;
    const cy = C.y - A.y;
    const D = 2 * (bx * cy - by * cx);
    if (Math.abs(D) < 1e-14) continue;
    const bb = bx * bx + by * by;
    const cc = cx * cx + cy * cy;
    const x = A.x + (cy * bb - by * cc) / D;
    const y = A.y + (bx * cc - cx * bb) / D;
    if (!o.inside(x, y)) continue;
    ofTri[t] = pts.length;
    pts.push(balance(o, tri, x, y) ?? { x, y, r: o.distance(x, y) });
  }

  // Points in the same place become one.
  const parent = pts.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const edges: { a: number; b: number; s: readonly Sample[] }[] = [];
  /** For each outward corner, the nearest centre-line point. */
  const intoCorner = new Map<number, number>();
  for (let e = 0; e < triangles.length; e++) {
    const a = ofTri[Math.floor(e / 3)]!;
    if (a < 0) continue;
    const i = triangles[e]!;
    if (samples[i]!.corner) {
      const old = intoCorner.get(i);
      const c = { ...samples[i]!, r: 0 };
      if (old === undefined || gap(pts[a]!, c) < gap(pts[old]!, c)) intoCorner.set(i, a);
    }
    const twin = halfedges[e]!;
    if (twin < e) continue;
    const b = ofTri[Math.floor(twin / 3)]!;
    if (b < 0) continue;
    const j = triangles[e % 3 === 2 ? e - 2 : e + 1]!;
    if (next[i] === j || next[j] === i) continue;
    if (gap(pts[a]!, pts[b]!) < SAME) {
      const [ra, rb] = [find(a), find(b)];
      if (ra !== rb) {
        if (pts[ra]!.r >= pts[rb]!.r) parent[rb] = ra;
        else parent[ra] = rb;
      }
    } else edges.push({ a, b, s: [samples[i]!, samples[j]!] });
  }
  const g = new Graph(pts);
  // Split links that bend (next to an inside corner the centre line is a curve) until each is straight enough.
  const bend = (a: number, b: number, s: readonly Sample[], depth: number) => {
    const [A, B] = [g.pts[a]!, g.pts[b]!];
    const mx = (A.x + B.x) / 2;
    const my = (A.y + B.y) / 2;
    if (depth < 12 && gap(A, B) > 2 * SAME) {
      const m = balance(o, s, mx, my) ?? { x: mx, y: my, r: o.distance(mx, my) };
      if (Math.hypot(m.x - mx, m.y - my) > LINK_TOL || Math.abs(m.r - (A.r + B.r) / 2) > LINK_TOL) {
        const k = g.add(m);
        bend(a, k, s, depth + 1);
        bend(k, b, s, depth + 1);
        return;
      }
    }
    g.link(a, b);
  };
  for (const { a, b, s } of edges) if (find(a) !== find(b)) bend(find(a), find(b), s, 0);
  for (const [i, a] of intoCorner) {
    const s = samples[i]!;
    g.link(g.add({ x: s.x, y: s.y, r: 0 }), find(a));
  }
  pts.forEach((_, i) => {
    if (i < parent.length && find(i) === i) g.used.add(i);
  });
  if (opt.rMax !== undefined) g.clip(opt.rMax);
  g.prune(opt.tol ?? BRANCH_TOL);
  return g.result();
}

class Graph {
  readonly pts: AxisPoint[];
  readonly links = new Map<number, Set<number>>();
  /** Points that count even with no links. */
  readonly used = new Set<number>();
  /** Ends made by clipping, where the cut carries on as a flat floor. */
  private readonly open = new Set<number>();

  constructor(pts: readonly AxisPoint[]) {
    this.pts = [...pts];
  }

  add(p: AxisPoint): number {
    this.pts.push(p);
    this.used.add(this.pts.length - 1);
    return this.pts.length - 1;
  }

  private of(a: number): Set<number> {
    let s = this.links.get(a);
    if (!s) this.links.set(a, (s = new Set()));
    return s;
  }

  link(a: number, b: number) {
    if (a === b) return;
    this.of(a).add(b);
    this.of(b).add(a);
  }

  private drop(a: number) {
    for (const b of this.of(a)) this.of(b).delete(a);
    this.links.delete(a);
    this.used.delete(a);
  }

  /** Keep only what is within rMax of the edge. */
  clip(rMax: number) {
    for (const a of [...this.used]) {
      const A = this.pts[a]!;
      if (A.r > rMax) continue;
      for (const b of [...this.of(a)]) {
        const B = this.pts[b]!;
        if (B.r <= rMax || this.open.has(b)) continue;
        const t = (rMax - A.r) / (B.r - A.r);
        const k = this.add({ x: A.x + (B.x - A.x) * t, y: A.y + (B.y - A.y) * t, r: rMax });
        this.open.add(k);
        this.link(a, k);
      }
    }
    for (const a of [...this.used]) if (this.pts[a]!.r > rMax) this.drop(a);
  }

  /** Take off side branches that add less than tol: every circle on them sticks out of the circle where they join by less. */
  prune(tol: number) {
    /** Circles of branches already taken off, by the point they joined. */
    const held = new Map<number, AxisPoint[]>();
    const circles = (i: number) => [this.pts[i]!, ...(held.get(i) ?? [])];
    const covers = (j: AxisPoint, c: AxisPoint) => gap(j, c) + c.r - j.r <= tol;
    for (let again = true; again; ) {
      again = false;
      const off: { branch: number[]; at: number }[] = [];
      for (const leaf of this.used) {
        if (this.of(leaf).size !== 1 || this.open.has(leaf)) continue;
        const branch = [leaf];
        let prev = leaf;
        let at = [...this.of(leaf)][0]!;
        while (this.of(at).size === 2 && !this.open.has(at)) {
          branch.push(at);
          const [p, q] = [...this.of(at)] as [number, number];
          const to = p === prev ? q : p;
          prev = at;
          at = to;
        }
        // The other end is an end too: a single line, looked at below.
        if (this.of(at).size === 1 && !this.open.has(at)) continue;
        const J = this.pts[at]!;
        if (branch.every((i) => circles(i).every((c) => covers(J, c)))) off.push({ branch, at });
      }
      for (const { branch, at } of off) {
        const list = held.get(at) ?? [];
        for (const i of branch) {
          list.push(...circles(i));
          this.drop(i);
        }
        held.set(at, list);
        again = true;
      }
    }
    // Lines so short that one plunge does the same job (circles), and stubs left at a clipped end.
    const seen = new Set<number>();
    for (const a of [...this.used]) {
      if (seen.has(a)) continue;
      const part = [a];
      seen.add(a);
      for (let i = 0; i < part.length; i++)
        for (const b of this.of(part[i]!))
          if (!seen.has(b)) {
            seen.add(b);
            part.push(b);
          }
      const big = part.reduce((m, i) => (this.pts[i]!.r > this.pts[m]!.r ? i : m));
      if (!part.every((i) => circles(i).every((c) => covers(this.pts[big]!, c)))) continue;
      for (const i of part) if (i !== big || this.open.has(big)) this.drop(i);
    }
    // Lone points beside a line that already does their job.
    for (const a of [...this.used]) {
      if (this.of(a).size) continue;
      const p = this.pts[a]!;
      for (const b of this.used)
        if (b !== a && covers(this.pts[b]!, p)) {
          this.drop(a);
          break;
        }
    }
  }

  result(): Axis {
    const ids = [...this.used];
    const at = new Map(ids.map((id, i) => [id, i]));
    const links: [number, number][] = [];
    for (const a of ids) for (const b of this.of(a)) if (a < b) links.push([at.get(a)!, at.get(b)!]);
    return { points: ids.map((i) => this.pts[i]!), links };
  }
}

/** Join an axis's links into as few long lines as it takes. A lone point is a line of one. */
export function axisLines(axis: Axis): AxisPoint[][] {
  const { points } = axis;
  const left = points.map(() => new Set<number>());
  for (const [a, b] of axis.links) {
    left[a]!.add(b);
    left[b]!.add(a);
  }
  const out: AxisPoint[][] = points.filter((_, i) => left[i]!.size === 0).map((p) => [p]);
  const walk = (from: number) => {
    const line = [points[from]!];
    let at = from;
    let dx = 0;
    let dy = 0;
    while (left[at]!.size) {
      // Carry straight on where lines cross.
      let to = -1;
      let best = -Infinity;
      for (const b of left[at]!) {
        const [vx, vy] = [points[b]!.x - points[at]!.x, points[b]!.y - points[at]!.y];
        const s = (vx * dx + vy * dy) / (Math.hypot(vx, vy) || 1);
        if (s > best) {
          best = s;
          to = b;
        }
      }
      left[at]!.delete(to);
      left[to]!.delete(at);
      const L = gap(points[at]!, points[to]!) || 1;
      dx = (points[to]!.x - points[at]!.x) / L;
      dy = (points[to]!.y - points[at]!.y) / L;
      line.push(points[to]!);
      at = to;
    }
    out.push(line);
  };
  // Start at the shallowest ends, so the bit ramps in along the line.
  const odd = points.map((_, i) => i).filter((i) => left[i]!.size % 2 === 1);
  odd.sort((a, b) => points[a]!.r - points[b]!.r);
  for (const i of odd) if (left[i]!.size % 2 === 1) walk(i);
  points.forEach((_, i) => {
    while (left[i]!.size) walk(i);
  });
  return out;
}
