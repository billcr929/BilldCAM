// Upscaling, apart from the model itself: the picture goes through in tiles
// that overlap, so its size doesn't matter and no seams show.

import { blur, isHardEdged, splitGreys, type Picture } from '../trace/image';
import { spreadColours } from './cutout';

/** The model makes pictures this many times bigger each way. */
export const UPSCALE = 4;
const TILE = 192;
/** How far the model looks around each pixel (17 layers, one pixel each), and one to spare. */
const AROUND = 18;

/** Runs the model on one tile: 3 × h × w in, 3 × 4h × 4w out, 0 to 1. */
export type RunTile = (rgb: Float32Array, w: number, h: number) => Promise<Float32Array>;

/** How much bigger a picture can usefully get when the tracer takes `most` pixels, or null if there is nothing to gain. */
export function upscaleBy(w: number, h: number, most: number): number | null {
  const k = Math.min(UPSCALE, Math.sqrt(most / (w * h)));
  return k >= 1.5 ? k : null;
}

export async function upscale(p: Picture, run: RunTile, onProgress: (part: number) => void): Promise<Picture> {
  const n = p.width * p.height;
  const alpha = new Float32Array(n);
  for (let i = 0; i < n; i++) alpha[i] = p.data[i * 4 + 3]! / 255;
  const clear = alpha.some((a) => a < 1);
  const rgb = clear ? spreadColours(p, alpha) : p.data;
  const planes = [0, 1, 2].map((c) => Float32Array.from({ length: n }, (_, i) => rgb[i * 4 + c]! / 255));
  const passes = clear ? 2 : 1;
  const big = await inTiles(soften(planes, p.width, p.height), p.width, p.height, run, (t) => onProgress(t / passes));
  // What is clear is a picture of its own, in grey.
  const shape = clear ? (await inTiles(soften([alpha, alpha, alpha], p.width, p.height), p.width, p.height, run, (t) => onProgress((1 + t) / 2)))[0]! : null;
  const out = new Uint8ClampedArray(n * UPSCALE * UPSCALE * 4);
  for (let i = 0; i < out.length / 4; i++) {
    for (let c = 0; c < 3; c++) out[i * 4 + c] = Math.round(big[c]![i]! * 255);
    out[i * 4 + 3] = shape ? Math.round(shape[i]! * 255) : 255;
  }
  return { width: p.width * UPSCALE, height: p.height * UPSCALE, data: out };
}

/** The model takes stair steps for real detail, so pictures without soft edges get them first. */
function soften(planes: Float32Array[], w: number, h: number): Float32Array[] {
  const grey = planes[0]!.map((r, i) => (0.299 * r + 0.587 * planes[1]![i]! + 0.114 * planes[2]![i]!) * 255);
  return isHardEdged(grey, splitGreys(grey)) ? planes.map((v) => blur(v, w, h, 0.7)) : planes;
}

async function inTiles(planes: readonly Float32Array[], w: number, h: number, run: RunTile, onProgress: (part: number) => void): Promise<Float32Array[]> {
  const W = w * UPSCALE;
  const out = planes.map(() => new Float32Array(W * h * UPSCALE));
  const across = Math.ceil(w / TILE);
  const down = Math.ceil(h / TILE);
  for (let k = 0; k < across * down; k++) {
    const x0 = (k % across) * TILE;
    const y0 = Math.floor(k / across) * TILE;
    const tw = Math.min(TILE, w - x0);
    const th = Math.min(TILE, h - y0);
    const iw = tw + 2 * AROUND;
    const ih = th + 2 * AROUND;
    const tile = new Float32Array(3 * iw * ih);
    for (let c = 0; c < 3; c++)
      for (let y = 0; y < ih; y++) {
        const row = Math.min(h - 1, Math.max(0, y0 + y - AROUND)) * w;
        for (let x = 0; x < iw; x++) tile[(c * ih + y) * iw + x] = planes[c]![row + Math.min(w - 1, Math.max(0, x0 + x - AROUND))]!;
      }
    const big = await run(tile, iw, ih);
    const bw = iw * UPSCALE;
    const bh = ih * UPSCALE;
    for (let c = 0; c < 3; c++)
      for (let y = 0; y < th * UPSCALE; y++) {
        const from = (c * bh + y + AROUND * UPSCALE) * bw + AROUND * UPSCALE;
        out[c]!.set(big.subarray(from, from + tw * UPSCALE), (y0 * UPSCALE + y) * W + x0 * UPSCALE);
      }
    onProgress((k + 1) / (across * down));
  }
  return out;
}
