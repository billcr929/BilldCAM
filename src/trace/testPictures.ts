// Pictures drawn from shapes whose true size is known, for the tests.

import { blur, type Picture } from './image';

type Rgb = readonly [number, number, number];

/** A shape: is this spot (pixels) inside it? */
export type Inside = (x: number, y: number) => boolean;

export const circle = (cx: number, cy: number, r: number): Inside => (x, y) => (x - cx) ** 2 + (y - cy) ** 2 < r * r;
export const rect = (x0: number, y0: number, x1: number, y1: number): Inside => (x, y) => x > x0 && x < x1 && y > y0 && y < y1;
export const roundRect = (x0: number, y0: number, x1: number, y1: number, r: number): Inside => (x, y) => {
  const dx = Math.max(x0 + r - x, x - x1 + r, 0);
  const dy = Math.max(y0 + r - y, y - y1 + r, 0);
  return dx * dx + dy * dy < r * r;
};
export const polygon = (pts: readonly (readonly [number, number])[]): Inside => (x, y) => {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [ax, ay] = pts[i]!;
    const [bx, by] = pts[j]!;
    if (ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * (bx - ax)) inside = !inside;
  }
  return inside;
};
export const stroke = (pts: readonly (readonly [number, number])[], width: number): Inside => (x, y) =>
  pts.slice(1).some(([bx, by], i) => {
    const [ax, ay] = pts[i]!;
    const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
    return Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)) < width / 2;
  });
export const but = (a: Inside, ...holes: Inside[]): Inside => (x, y) => a(x, y) && !holes.some((h) => h(x, y));

/** Paint shapes in order on a plain background, with soft edges (8 × 8 spots in every pixel) unless `hard`. */
export function paint(width: number, height: number, shapes: readonly (readonly [Inside, Rgb])[], opt: { paper?: Rgb; hard?: boolean } = {}): Picture {
  const data = new Uint8ClampedArray(width * height * 4);
  const n = opt.hard ? 1 : 8;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const sum = [0, 0, 0];
      for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
          let c = opt.paper ?? [255, 255, 255];
          for (const [inside, rgb] of shapes) if (inside(x + (i + 0.5) / n, y + (j + 0.5) / n)) c = rgb;
          for (const k of [0, 1, 2] as const) sum[k]! += c[k];
        }
      for (const k of [0, 1, 2]) data[(y * width + x) * 4 + k] = sum[k]! / (n * n);
      data[(y * width + x) * 4 + 3] = 255;
    }
  return { width, height, data };
}

/** Like a phone photo of a drawing: grey ink, light falling off to one side, and grain. */
export function photograph(p: Picture): Picture {
  const data = p.data.slice();
  let seed = 7;
  const grain = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647 - 0.5;
  };
  for (let i = 0; i < p.width * p.height; i++) {
    const light = 1 - 0.5 * ((i % p.width) / p.width);
    const g = (grain() + grain()) * 14;
    for (const k of [0, 1, 2]) data[i * 4 + k] = (45 + p.data[i * 4 + k]! * 0.75) * light + g;
  }
  return { ...p, data };
}

/** Sharpened as photo editors do it: every edge overshoots, leaving a thin bright or dark fringe. */
export function sharpen(p: Picture, amount = 1.5): Picture {
  const { width: w, height: h } = p;
  const data = p.data.slice();
  for (const c of [0, 1, 2]) {
    const plain = Float32Array.from({ length: w * h }, (_, i) => p.data[i * 4 + c]!);
    const soft = blur(plain, w, h, 1.5);
    for (let i = 0; i < w * h; i++) data[i * 4 + c] = plain[i]! + amount * (plain[i]! - soft[i]!);
  }
  return { ...p, data };
}
