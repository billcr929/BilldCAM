// Background removal, apart from the model itself: the picture as the model
// wants it, its answer as a mask, touching the mask up by hand, and clearing
// what the mask leaves out.

import type { Picture } from '../trace/image';
import { resize } from './resize';

/** The model looks at every picture at this size. */
export const CUTOUT_SIZE = 1024;

/** How much of each pixel is the subject: 0 to 1. */
export interface Mask {
  readonly width: number;
  readonly height: number;
  readonly data: Float32Array;
}

/** A rectangle, in the picture's pixels. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** One stroke of the touch-up brush, in the full picture's pixels. */
export interface Stroke {
  readonly keep: boolean;
  readonly radius: number;
  readonly points: readonly (readonly [number, number])[];
}

const MEAN = [0.485, 0.456, 0.406] as const;
const SPREAD = [0.229, 0.224, 0.225] as const;

/** The picture as the model wants it: 1024 × 1024, one colour after the other, on white where it was clear. */
export function cutoutInput(p: Picture): Float32Array {
  const n = CUTOUT_SIZE * CUTOUT_SIZE;
  const rgb = new Uint8ClampedArray(p.width * p.height * 3);
  for (let i = 0; i < p.width * p.height; i++) {
    const a = p.data[i * 4 + 3]! / 255;
    for (let c = 0; c < 3; c++) rgb[i * 3 + c] = p.data[i * 4 + c]! * a + 255 * (1 - a);
  }
  const small = resize(rgb, p.width, p.height, CUTOUT_SIZE, CUTOUT_SIZE, 3);
  const out = new Float32Array(n * 3);
  for (let c = 0; c < 3; c++) for (let i = 0; i < n; i++) out[c * n + i] = (small[i * 3 + c]! / 255 - MEAN[c]!) / SPREAD[c]!;
  return out;
}

/** The model's raw answer as a mask. */
export function cutoutMask(answer: Float32Array): Mask {
  return { width: CUTOUT_SIZE, height: CUTOUT_SIZE, data: answer.map((v) => 1 / (1 + Math.exp(-v))) };
}

/** Whether the model found anything to keep, and anything to take away. */
export function maskFinds({ data }: Mask): { subject: boolean; background: boolean } {
  let kept = 0;
  for (const v of data) if (v >= 0.5) kept++;
  return { subject: kept > data.length * 0.001, background: kept < data.length * 0.999 };
}

/** The part of a mask that covers `part`, at W × H. The mask was made for `whole`. */
export function maskFor(mask: Mask, whole: Rect, part: Rect, W: number, H: number): Mask {
  const kx = W / part.w;
  const ky = H / part.h;
  const fullW = Math.max(1, Math.round(whole.w * kx));
  const fullH = Math.max(1, Math.round(whole.h * ky));
  const big = resize(mask.data, mask.width, mask.height, fullW, fullH);
  const x0 = Math.round((part.x - whole.x) * kx);
  const y0 = Math.round((part.y - whole.y) * ky);
  const data = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data[y * W + x] = big[Math.min(fullH - 1, y0 + y) * fullW + Math.min(fullW - 1, x0 + x)]!;
  return { width: W, height: H, data };
}

/** The mask after some brush strokes, in order. `part` is where the mask lies in the picture. */
export function touchUp(mask: Mask, part: Rect, strokes: readonly Stroke[]): Mask {
  if (strokes.length === 0) return mask;
  const { width: w, height: h } = mask;
  const data = mask.data.slice();
  const kx = w / part.w;
  const ky = h / part.h;
  for (const s of strokes) {
    const r = s.radius * kx;
    const pts = s.points.map(([x, y]) => [(x - part.x) * kx, (y - part.y) * ky] as const);
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)]!;
      const b = pts[i]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const l2 = dx * dx + dy * dy;
      const y1 = Math.min(h - 1, Math.ceil(Math.max(a[1], b[1]) + r + 1));
      const x1 = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0]) + r + 1));
      for (let y = Math.max(0, Math.floor(Math.min(a[1], b[1]) - r - 1)); y <= y1; y++)
        for (let x = Math.max(0, Math.floor(Math.min(a[0], b[0]) - r - 1)); x <= x1; x++) {
          const px = x + 0.5 - a[0];
          const py = y + 0.5 - a[1];
          const t = l2 > 0 ? Math.min(1, Math.max(0, (px * dx + py * dy) / l2)) : 0;
          // A soft edge one pixel wide, so the trace can follow the brush closely.
          const cover = Math.min(1, Math.max(0, r + 0.5 - Math.hypot(px - t * dx, py - t * dy)));
          const at = y * w + x;
          data[at] = s.keep ? Math.max(data[at]!, cover) : Math.min(data[at]!, 1 - cover);
        }
    }
  }
  return { width: w, height: h, data };
}

/**
 * Clear what the mask leaves out. A pixel on the subject's edge is part
 * background, so it takes its colour from the subject beside it: otherwise
 * the old background would come back as a thin outline in the trace.
 */
export function clearBackground(p: Picture, mask: Mask): Picture {
  const n = p.width * p.height;
  const sure = new Float32Array(n);
  for (let i = 0; i < n; i++) sure[i] = Math.min(1, Math.max(0, (mask.data[i]! - 0.9) / 0.09)) * (p.data[i * 4 + 3]! / 255);
  const data = spreadColours(p, sure);
  for (let i = 0; i < n; i++) data[i * 4 + 3] = Math.round(mask.data[i]! * p.data[i * 4 + 3]!);
  return { width: p.width, height: p.height, data };
}

/** Pixels whose colour isn't `sure` (0 to 1) take on that of the sure pixels nearest them. */
export function spreadColours(p: Picture, sure: Float32Array): Uint8ClampedArray {
  interface Level {
    readonly w: number;
    readonly h: number;
    /** Red, green and blue times how sure, then how sure. */
    readonly v: Float32Array;
  }
  const first = new Float32Array(sure.length * 4);
  for (let i = 0; i < sure.length; i++) {
    for (let c = 0; c < 3; c++) first[i * 4 + c] = p.data[i * 4 + c]! * sure[i]!;
    first[i * 4 + 3] = sure[i]!;
  }
  // Halve again and again, keeping only sure colours, until one pixel is left…
  const levels: Level[] = [{ w: p.width, h: p.height, v: first }];
  for (let l = levels[0]!; l.w > 1 || l.h > 1; l = levels[levels.length - 1]!) {
    const w = Math.ceil(l.w / 2);
    const h = Math.ceil(l.h / 2);
    const v = new Float32Array(w * h * 4);
    for (let y = 0; y < l.h; y++) for (let x = 0; x < l.w; x++) for (let c = 0; c < 4; c++) v[((y >> 1) * w + (x >> 1)) * 4 + c]! += l.v[(y * l.w + x) * 4 + c]!;
    // Sure enough is sure: the weight is capped at 1.
    for (let i = 0; i < w * h; i++) {
      const s = v[i * 4 + 3]!;
      if (s > 1) for (let c = 0; c < 4; c++) v[i * 4 + c]! /= s;
    }
    levels.push({ w, h, v });
  }
  // …then come back up, filling each gap from the level above.
  for (let k = levels.length - 2; k >= 0; k--) {
    const big = levels[k]!;
    const small = levels[k + 1]!;
    for (let y = 0; y < big.h; y++)
      for (let x = 0; x < big.w; x++) {
        const i = (y * big.w + x) * 4;
        const gap = 1 - big.v[i + 3]!;
        if (gap <= 0) continue;
        const j = ((y >> 1) * small.w + (x >> 1)) * 4;
        for (let c = 0; c < 4; c++) big.v[i + c]! += gap * small.v[j + c]!;
      }
  }
  const out = new Uint8ClampedArray(p.data);
  for (let i = 0; i < sure.length; i++) {
    const s = first[i * 4 + 3]!;
    if (s > 0) for (let c = 0; c < 3; c++) out[i * 4 + c] = first[i * 4 + c]! / s;
  }
  return out;
}
