// Areas the V-carve and inlay tests cut: easy ones, letter-like ones, and
// awkward ones made at random (repeatably, from a seed).

import type { Paths64 } from 'clipper2-ts';
import { bezierPoints } from '../core/geometry';
import { SCALE, minus, offset, unite } from './clip';

type V = readonly [number, number];

export const poly = (...pts: V[]): Paths64 => [pts.map(([x, y]) => ({ x: Math.round(x * SCALE), y: Math.round(y * SCALE) }))];
export const box = (x0: number, y0: number, x1: number, y1: number) => poly([x0, y0], [x1, y0], [x1, y1], [x0, y1]);

export function circle(cx: number, cy: number, r: number, tol = 0.005): Paths64 {
  const n = Math.ceil(Math.PI / Math.acos(1 - tol / r));
  return poly(...Array.from({ length: n }, (_, i): V => [cx + r * Math.cos((2 * Math.PI * i) / n), cy + r * Math.sin((2 * Math.PI * i) / n)]));
}

export function ellipse(cx: number, cy: number, rx: number, ry: number, n = 200): Paths64 {
  return poly(...Array.from({ length: n }, (_, i): V => [cx + rx * Math.cos((2 * Math.PI * i) / n), cy + ry * Math.sin((2 * Math.PI * i) / n)]));
}

export function star(points: number, outer: number, inner: number): Paths64 {
  return poly(
    ...Array.from({ length: points * 2 }, (_, i): V => {
      const r = i % 2 ? inner : outer;
      const a = Math.PI / 2 + (Math.PI * i) / points;
      return [r * Math.cos(a), r * Math.sin(a)];
    }),
  );
}

/** A leaf drawn with two curves, sharp at both ends, with a curved slot through it. */
export function leaf(): Paths64 {
  const c = (a: V, b: V, d: V, e: V) => bezierPoints([...a], [...b], [...d], [...e], 0.005);
  const blade = poly(...c([0, 0], [10, 14], [30, 14], [42, 0]).slice(0, -1), ...c([42, 0], [30, -9], [12, -11], [0, 0]).slice(0, -1));
  const vein = poly(...c([6, 0.4], [14, 3], [24, 3], [36, 0.2]).slice(0, -1), ...c([36, 0.2], [24, 1.5], [14, 1.5], [6, 0.4]).slice(0, -1));
  return minus(unite(blade), unite(vein));
}

/** Overlapping blobs, bars and holes: a different awkward area for every seed. */
export function scribble(seed: number): Paths64 {
  let s = seed * 7919 + 13;
  const rnd = () => {
    s = (Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9) | 0;
    return ((s ^ (s >>> 13)) >>> 0) / 4294967296;
  };
  const shape = (): Paths64 => {
    const [x, y] = [rnd() * 30, rnd() * 30];
    const k = rnd();
    if (k < 0.35) return circle(x, y, 1.5 + rnd() * 6);
    const a = rnd() * Math.PI;
    const [L, W] = [4 + rnd() * 14, 0.8 + rnd() * 4];
    const at = (u: number, v: number): V => [x + u * Math.cos(a) - v * Math.sin(a), y + u * Math.sin(a) + v * Math.cos(a)];
    return k < 0.7 ? poly(at(-L, -W), at(L, -W), at(L, W), at(-L, W)) : poly(at(-L, -W), at(L, 0), at(-L, W * 2));
  };
  let out: Paths64 = [];
  for (let i = 0; i < 5; i++) out = unite(out, shape());
  for (let i = 0; i < 3; i++) out = minus(out, shape());
  // Clear away slivers thinner than any bit could show.
  return offset(offset(out, -0.05), 0.05);
}

export const SHAPES: readonly (readonly [string, Paths64])[] = [
  ['square', box(0, 0, 20, 20)],
  ['long bar', box(0, 0, 60, 4)],
  ['circle', circle(0, 0, 8)],
  ['ellipse', ellipse(0, 0, 15, 6)],
  ['five-point star', star(5, 20, 8)],
  ['thin 24-point star', star(24, 20, 14)],
  ['needle', poly([0, 0], [40, 1.5], [0, 3])],
  ['letter L', poly([0, 0], [18, 0], [18, 5], [6, 5], [6, 25], [0, 25])],
  ['letter O', minus(ellipse(0, 0, 11, 15), ellipse(0, 0, 6, 11))],
  ['letter B', minus(minus(unite(unite(box(0, 0, 9, 28), circle(9, 7, 7)), unite(circle(8, 21, 7), box(0, 0, 4, 28))), box(4, 4, 9, 10)), box(4, 18, 8, 24))],
  ['plus sign', unite(box(-15, -3, 15, 3), box(-3, -15, 3, 15))],
  ['square ring', minus(box(0, 0, 30, 30), box(5, 8, 22, 24))],
  ['rounded square', offset(box(0, 0, 14, 14), 4)],
  ['leaf with a slot', leaf()],
];
