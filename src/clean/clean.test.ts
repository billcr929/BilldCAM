import { readFileSync } from 'node:fs';
import * as ort from 'onnxruntime-web/wasm';
import { describe, expect, it } from 'vitest';
import { blur, type Picture } from '../trace/image';
import { but, circle, paint, rect } from '../trace/testPictures';
import { DEFAULT_SETTINGS, forEnlarged, Tracer, type TraceMode } from '../trace/trace';
import { clearBackground, cutoutInput, CUTOUT_SIZE, maskFinds, maskFor, spreadColours, touchUp, type Mask } from './cutout';
import { resize } from './resize';
import { upscale, upscaleBy } from './upscale';

const pixel = (p: Picture, x: number, y: number) => [...p.data.slice((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)];
/** How much of each pixel a shape covers. */
const maskOf = (w: number, h: number, inside: ReturnType<typeof circle>): Mask => {
  const p = paint(w, h, [[inside, [0, 0, 0]]]);
  return { width: w, height: h, data: Float32Array.from({ length: w * h }, (_, i) => 1 - p.data[i * 4]! / 255) };
};
const trace = (p: Picture, mode: TraceMode, more = {}) => new Tracer(p).trace({ ...DEFAULT_SETTINGS, mode, ...more });

describe('resize', () => {
  it('keeps flat colour flat and averages when shrinking', () => {
    expect([...resize([7, 7, 7, 7], 2, 2, 5, 3)].every((v) => Math.abs(v - 7) < 1e-5)).toBe(true);
    const stripes = Float32Array.from({ length: 64 }, (_, i) => i % 2);
    expect([...resize(stripes, 64, 1, 8, 1)].every((v) => Math.abs(v - 0.5) < 0.03)).toBe(true);
  });
  it('keeps edges where they were', () => {
    const step = Float32Array.from({ length: 10 }, (_, i) => (i < 5 ? 0 : 1));
    const big = resize(step, 10, 1, 40, 1);
    expect(big[19]! + big[20]!).toBeCloseTo(1, 5);
  });
});

describe('background removal', () => {
  it('hands the model a normalised picture, on white where it is clear', () => {
    const input = cutoutInput({ width: 2, height: 1, data: new Uint8ClampedArray([0, 0, 0, 0, 0, 0, 0, 0]) });
    expect(input.length).toBe(3 * CUTOUT_SIZE * CUTOUT_SIZE);
    expect(input[0]).toBeCloseTo((1 - 0.485) / 0.229, 4);
  });
  it('says when there is no subject or no background', () => {
    const flat = (v: number): Mask => ({ width: 10, height: 10, data: new Float32Array(100).fill(v) });
    expect(maskFinds(flat(0))).toEqual({ subject: false, background: true });
    expect(maskFinds(flat(1))).toEqual({ subject: true, background: false });
  });
  it('fits the mask to a crop', () => {
    const m = maskFor(maskOf(100, 100, rect(50, 0, 100, 100)), { x: 10, y: 10, w: 200, h: 200 }, { x: 60, y: 10, w: 100, h: 50 }, 100, 50);
    // The edge is at 110 in the picture, 50 into the crop.
    expect(m.data[48]).toBeLessThan(0.2);
    expect(m.data[52]).toBeGreaterThan(0.8);
  });
  it('leaves no trace of the old background along the edge', () => {
    // A red disc on blue: its edge pixels are purple.
    const p = paint(80, 80, [[circle(40, 40, 25), [200, 30, 30]]], { paper: [20, 40, 220] });
    const cut = clearBackground(p, maskOf(80, 80, circle(40, 40, 25)));
    let seen = 0;
    for (let i = 0; i < 80 * 80; i++) {
      if (cut.data[i * 4 + 3]! < 10) continue;
      seen++;
      for (const [c, v] of [200, 30, 30].entries()) expect(Math.abs(cut.data[i * 4 + c]! - v)).toBeLessThan(8);
    }
    expect(seen).toBeGreaterThan(1900);
    expect(pixel(cut, 2, 2)[3]).toBe(0);
  });
  it('leaves a picture with nothing sure in it alone', () => {
    const p = paint(5, 5, [], { paper: [9, 8, 7] });
    expect([...spreadColours(p, new Float32Array(25))]).toEqual([...p.data]);
  });
  it('keeps and erases with the brush', () => {
    const none: Mask = { width: 100, height: 100, data: new Float32Array(10000) };
    const at = { x: 0, y: 0, w: 200, h: 200 }; // half size
    const m = touchUp(none, at, [
      { keep: true, radius: 20, points: [[40, 100], [160, 100]] },
      { keep: false, radius: 10, points: [[100, 100]] },
    ]);
    const get = (x: number, y: number) => m.data[y * 100 + x];
    expect([get(20, 50), get(35, 58), get(35, 62), get(50, 50), get(50, 57)]).toEqual([1, 1, 0, 0, 1]);
    // A straight band with round ends, and the hole.
    const area = m.data.reduce((a, b) => a + b, 0);
    expect(area).toBeCloseTo(60 * 20 + Math.PI * 100 - Math.PI * 25, -1);
    expect(none.data.some((v) => v > 0)).toBe(false);
  });
});

describe('tracing a cut-out picture', () => {
  // A white shirt and a dark coat on a green wall.
  const art = paint(200, 160, [[rect(40, 40, 160, 160), [30, 30, 40]], [rect(80, 40, 120, 160), [250, 250, 250]]], { paper: [90, 160, 90] });
  const cut = clearBackground(art, maskOf(200, 160, rect(40, 40, 160, 160)));

  it('does not take white in the subject for paper', () => {
    const r = trace(cut, 'colours');
    expect(r.hasClear).toBe(true);
    expect(r.skipped).toEqual([r.clearColour]);
    expect(r.palette).toHaveLength(3);
    // The shirt, and the coat either side of it.
    expect(r.layers.flatMap((l) => l.shapes)).toHaveLength(3);
  });
  it('traces the silhouette', () => {
    const r = trace(cut, 'silhouette');
    const [s, ...rest] = r.layers.flatMap((l) => l.shapes);
    expect(rest).toHaveLength(0);
    const xs = s!.pieces.flatMap((p) => ('a' in p ? [p.a[0]] : []));
    expect(Math.min(...xs)).toBeCloseTo(40, 0);
    expect(Math.max(...xs)).toBeCloseTo(160, 0);
  });
  it('says so when nothing is clear', () => {
    expect(trace(art, 'colours')).toMatchObject({ hasClear: false, clearColour: null });
  });
});

describe('upscaling', () => {
  it('stops at what the tracer takes', () => {
    expect(upscaleBy(300, 300, 5e6)).toBe(4);
    expect(upscaleBy(1000, 1000, 5e6)).toBeCloseTo(Math.sqrt(5));
    expect(upscaleBy(2000, 1500, 5e6)).toBeNull();
  });

  /** Stands in for the model: every pixel becomes 4 × 4 of the same. */
  const repeat = async (rgb: Float32Array, w: number, h: number) => {
    const out = new Float32Array(3 * w * h * 16);
    for (let c = 0; c < 3; c++) for (let y = 0; y < h * 4; y++) for (let x = 0; x < w * 4; x++) out[(c * h * 4 + y) * w * 4 + x] = rgb[(c * h + (y >> 2)) * w + (x >> 2)]!;
    return out;
  };
  it('puts tiles together without a gap or a shift', async () => {
    const w = 200;
    const h = 197;
    const data = Uint8ClampedArray.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 255 : 100 + ((i >> 2) % w) / 4 + Math.floor((i >> 2) / w) / 3));
    const parts: number[] = [];
    const big = await upscale({ width: w, height: h, data }, repeat, (t) => parts.push(t));
    expect([big.width, big.height]).toEqual([800, 788]);
    expect(parts).toEqual([0.25, 0.5, 0.75, 1]);
    let off = 0;
    for (let y = 0; y < 788; y++) for (let x = 0; x < 800; x++) for (let c = 0; c < 4; c++) off = Math.max(off, Math.abs(big.data[(y * 800 + x) * 4 + c]! - data[((y >> 2) * w + (x >> 2)) * 4 + c]!));
    expect(off).toBe(0);
  });

  // The real model, on art whose true shape is known.
  let session: Promise<ort.InferenceSession> | null = null;
  const real = async (rgb: Float32Array, w: number, h: number) => {
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = readFileSync(new URL('../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', import.meta.url)).buffer as ArrayBuffer;
    session ??= ort.InferenceSession.create(readFileSync(new URL('./models/upscale.onnx', import.meta.url)));
    return (await (await session).run({ in: new ort.Tensor('float32', rgb, [1, 3, h, w]) })).out!.data as Float32Array;
  };
  const enlarge = (p: Picture) => upscale(p, real, () => {});

  it('keeps a thin gap that is lost when a small, blurry picture is traced as it is', async () => {
    const sharp = paint(72, 72, [[but(circle(36, 36, 28), rect(35, 18, 36.4, 54)), [0, 0, 0]]]);
    const grey = blur(Float32Array.from({ length: 72 * 72 }, (_, i) => sharp.data[i * 4]!), 72, 72, 1.1);
    const small: Picture = { ...sharp, data: Uint8ClampedArray.from({ length: 72 * 72 * 4 }, (_, i) => (i % 4 === 3 ? 255 : grey[i >> 2]!)) };
    const shapes = (p: Picture, times: number) => new Tracer(p).trace(forEnlarged(DEFAULT_SETTINGS, times)).layers[0]!.shapes;
    expect(shapes(small, 1)).toHaveLength(1);
    const after = shapes(await enlarge(small), 4);
    expect(after).toHaveLength(2);
    // The gap is where it was drawn, and about as wide.
    const [gap] = after.filter((s) => s.pieces.length > 1 || s.pieces[0]!.kind !== 'circle');
    const xs = gap!.pieces.flatMap((p) => ('a' in p ? [p.a[0] / 4] : []));
    const ys = gap!.pieces.flatMap((p) => ('a' in p ? [p.a[1] / 4] : []));
    expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(35.7, 0);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(33);
  });
  it('keeps clear parts clear', async () => {
    const cut = clearBackground(paint(60, 60, [[circle(30, 30, 20), [200, 30, 30]]], { paper: [20, 40, 220] }), maskOf(60, 60, circle(30, 30, 20)));
    const big = await enlarge(cut);
    expect(pixel(big, 4, 4)[3]).toBeLessThan(6);
    const [r, , b, a] = pixel(big, 120, 120);
    expect([r! > 170, b! < 70, a! > 249]).toEqual([true, true, true]);
    const [s] = trace(big, 'silhouette').layers[0]!.shapes;
    const p = s!.pieces[0]!;
    expect(p.kind === 'circle' && Math.abs(p.r / 4 - 20) < 0.15).toBe(true);
  });
});
