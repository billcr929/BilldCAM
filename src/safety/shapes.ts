// Shapes for made-up jobs. Each knows its own exact geometry (how far a point
// is from its edge), so the check never asks the app where an edge is.

import type { Command } from '../core/commands';

/** Repeatable random numbers (mulberry32): the same seed always makes the same job. */
export class Rand {
  constructor(private s: number) {}
  next(): number {
    this.s = (this.s + 0x6d2b79f5) | 0;
    let t = Math.imul(this.s ^ (this.s >>> 15), 1 | this.s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  /** From a to b, rounded to 0.001. */
  num(a: number, b: number): number {
    return Math.round((a + (b - a) * this.next()) * 1000) / 1000;
  }
  int(a: number, b: number): number {
    return a + Math.floor(this.next() * (b - a + 1));
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  pick<T>(list: readonly T[]): T {
    return list[Math.floor(this.next() * list.length)]!;
  }
}

export interface Shape {
  readonly what: string;
  readonly add: Command;
  /** mm from the edge: below zero inside, above zero outside. */
  readonly edge: (x: number, y: number) => number;
  /** Points on the edge, close enough together to test whether shapes clear each other. */
  readonly outline: readonly (readonly [number, number])[];
}

type P = readonly [number, number];

function polygonEdge(pts: readonly P[]) {
  return (x: number, y: number) => {
    let d2 = Infinity;
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [ax, ay] = pts[j]!;
      const [bx, by] = pts[i]!;
      const ex = bx - ax;
      const ey = by - ay;
      const t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey)));
      d2 = Math.min(d2, (x - ax - t * ex) ** 2 + (y - ay - t * ey) ** 2);
      if (ay > y !== by > y && x < ax + ((y - ay) / ey) * ex) inside = !inside;
    }
    return inside ? -Math.sqrt(d2) : Math.sqrt(d2);
  };
}

function walk(pts: readonly P[]): P[] {
  return pts.flatMap((a, i) => {
    const b = pts[(i + 1) % pts.length]!;
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1])));
    return Array.from({ length: n }, (_, k): P => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  });
}

export function circle(cx: number, cy: number, r: number): Shape {
  return {
    what: `circle ⌀${(2 * r).toFixed(1)}`,
    add: { type: 'addCurves', points: [{ x: cx, y: cy }], curves: [{ kind: 'circle', center: 0, r }] },
    edge: (x, y) => Math.hypot(x - cx, y - cy) - r,
    outline: Array.from({ length: 90 }, (_, i): P => [cx + r * Math.cos((i * Math.PI) / 45), cy + r * Math.sin((i * Math.PI) / 45)]),
  };
}

export function polygon(pts: readonly P[], what = `${pts.length} corners`): Shape {
  return {
    what,
    add: {
      type: 'addCurves',
      points: pts.map(([x, y]) => ({ x, y })),
      curves: pts.map((_, i) => ({ kind: 'line' as const, a: i, b: (i + 1) % pts.length })),
    },
    edge: polygonEdge(pts),
    outline: walk(pts),
  };
}

export const rectangle = (cx: number, cy: number, w: number, h: number): Shape =>
  polygon(
    [
      [cx - w / 2, cy - h / 2],
      [cx + w / 2, cy - h / 2],
      [cx + w / 2, cy + h / 2],
      [cx - w / 2, cy + h / 2],
    ],
    `${w.toFixed(1)} x ${h.toFixed(1)} rectangle`,
  );

/** A rectangle with true arcs for corners. */
export function rounded(cx: number, cy: number, w: number, h: number, r: number): Shape {
  const x0 = cx - w / 2;
  const x1 = cx + w / 2;
  const y0 = cy - h / 2;
  const y1 = cy + h / 2;
  const edge = (x: number, y: number) => {
    const qx = Math.abs(x - cx) - (w / 2 - r);
    const qy = Math.abs(y - cy) - (h / 2 - r);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  };
  return {
    what: `${w.toFixed(1)} x ${h.toFixed(1)} rounded ${r.toFixed(1)}`,
    add: {
      type: 'addCurves',
      points: [
        { x: x0 + r, y: y0 }, { x: x1 - r, y: y0 }, { x: x1, y: y0 + r }, { x: x1, y: y1 - r },
        { x: x1 - r, y: y1 }, { x: x0 + r, y: y1 }, { x: x0, y: y1 - r }, { x: x0, y: y0 + r },
        { x: x1 - r, y: y0 + r }, { x: x1 - r, y: y1 - r }, { x: x0 + r, y: y1 - r }, { x: x0 + r, y: y0 + r },
      ],
      curves: [
        { kind: 'line', a: 0, b: 1 }, { kind: 'arc', center: 8, start: 1, end: 2 },
        { kind: 'line', a: 2, b: 3 }, { kind: 'arc', center: 9, start: 3, end: 4 },
        { kind: 'line', a: 4, b: 5 }, { kind: 'arc', center: 10, start: 5, end: 6 },
        { kind: 'line', a: 6, b: 7 }, { kind: 'arc', center: 11, start: 7, end: 0 },
      ],
    },
    edge,
    outline: walk([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]),
  };
}

/** A smooth closed blob of Bézier curves. */
export function blob(cx: number, cy: number, radii: readonly number[]): Shape {
  const n = radii.length;
  const at = (i: number): P => {
    const a = (2 * Math.PI * i) / n;
    const r = radii[((i % n) + n) % n]!;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  };
  // Catmull-Rom handles: smooth through every point.
  const handle = (i: number, s: number): P => {
    const [px, py] = at(i - 1);
    const [qx, qy] = at(i + 1);
    const [x, y] = at(i);
    return [x + (s * (qx - px)) / 6, y + (s * (qy - py)) / 6];
  };
  const points: { x: number; y: number }[] = [];
  const add = ([x, y]: P) => points.push({ x, y }) - 1;
  const ends = Array.from({ length: n }, (_, i) => add(at(i)));
  const fine: P[] = [];
  const curves = ends.map((a, i) => {
    const p = [at(i), handle(i, 1), handle(i + 1, -1), at(i + 1)] as const;
    for (let k = 0; k < 24; k++) {
      const t = k / 24;
      const u = 1 - t;
      const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
      fine.push([p.reduce((s, q, m) => s + w[m]! * q[0], 0), p.reduce((s, q, m) => s + w[m]! * q[1], 0)]);
    }
    return { kind: 'bezier' as const, a, c1: add(p[1]), c2: add(p[2]), b: ends[(i + 1) % n]! };
  });
  return { what: `blob of ${n} curves`, add: { type: 'addCurves', points, curves }, edge: polygonEdge(fine), outline: fine };
}

/** Any shape, about `size` across, centred near (cx, cy). */
export function randomShape(r: Rand, cx: number, cy: number, size: number): Shape {
  const w = r.num(size * 0.6, size);
  const h = r.num(size * 0.4, size);
  switch (r.int(0, 5)) {
    case 0:
      return circle(cx, cy, r.num(size * 0.3, size * 0.5));
    case 1:
      return rectangle(cx, cy, w, h);
    case 2:
      return rounded(cx, cy, w, h, r.num(0.08, 0.45) * Math.min(w, h));
    case 3: {
      // An L, turned a random way.
      const a = r.num(0, 2 * Math.PI);
      const t = r.num(0.3, 0.6);
      const pts: P[] = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, -h / 2 + h * t], [-w / 2 + w * t, -h / 2 + h * t], [-w / 2 + w * t, h / 2], [-w / 2, h / 2]];
      return polygon(pts.map(([x, y]): P => [cx + 0.75 * (x * Math.cos(a) - y * Math.sin(a)), cy + 0.75 * (x * Math.sin(a) + y * Math.cos(a))]), 'L shape');
    }
    case 4: {
      const n = r.int(3, 9);
      const a = r.num(0, 6);
      return polygon(Array.from({ length: n }, (_, i): P => {
        const d = r.num(size * 0.25, size * 0.5);
        const q = a + (2 * Math.PI * i) / n;
        return [cx + d * Math.cos(q), cy + d * Math.sin(q)];
      }));
    }
    default:
      return blob(cx, cy, Array.from({ length: r.int(4, 8) }, () => r.num(size * 0.28, size * 0.48)));
  }
}
