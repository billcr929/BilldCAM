// A picture being traced: opening it, cropping it, the settings, and keeping
// the preview up to date from the worker. None of it is part of the job until
// the user clicks Trace.

import { useEffect, useMemo, useRef, useState } from 'react';
import { clearBackground, maskFinds, maskFor, touchUp, type Mask, type Rect, type Stroke } from '../clean/cutout';
import { upscaleBy } from '../clean/upscale';
import { MM_PER_INCH } from '../core/units';
import type { Command } from '../core/commands';
import { dotsPerInch } from '../trace/dpi';
import { shapesToSketch } from '../trace/toSketch';
import { DEFAULT_SETTINGS, forEnlarged, suggest, type TraceResult, type TraceSettings } from '../trace/trace';
import type { FromWorker, ToWorker } from '../trace/worker';
import { tracePaths, type TraceOverlay } from '../views/traceOverlay';
import { useCleaner, type Cleaning } from './useCleaner';

export const PICTURE_ACCEPT = '.png,.jpg,.jpeg,.webp,.bmp,.gif';
export const isPicture = (f: File) => f.type.startsWith('image/') && f.type !== 'image/svg+xml';

/** Pictures are traced at up to this many pixels; more adds time, not detail. */
const MOST_PIXELS = 5_000_000;
/** Longest side of a picture that doesn't say its size, mm. */
const USUAL_SIZE = 6 * MM_PER_INCH;

interface Session {
  readonly name: string;
  readonly full: ImageBitmap;
  /** Part of the picture, in its own pixels. */
  readonly crop: Rect;
  /** The background removed: the mask, the part of the picture it was made for, and touch-ups. */
  readonly cutout: { readonly mask: Mask; readonly of: Rect; readonly strokes: readonly Stroke[] } | null;
  /** That part of the picture made bigger. */
  readonly bigger: { readonly image: HTMLCanvasElement; readonly of: Rect } | null;
  /** mm per pixel of the full picture. */
  readonly scale: number;
  /** Middle of the full picture, mm. */
  readonly cx: number;
  readonly cy: number;
}

export interface TraceState {
  readonly name: string;
  readonly settings: TraceSettings;
  readonly result: TraceResult | null;
  readonly busy: boolean;
  readonly cropped: boolean;
  /** The part of the picture in use. A new object only when that changes. */
  readonly area: Rect;
  /** Size of the (cropped) picture, mm. */
  readonly width: number;
  readonly height: number;
  readonly fade: number;
  readonly shapeCount: number;
  readonly nodeCount: number;
  readonly overlay: TraceOverlay;
  set(patch: Partial<TraceSettings>): void;
  setFade(fade: number): void;
  /** Resize in proportion, keeping the bottom left corner still. */
  setWidth(mm: number): void;
  setHeight(mm: number): void;
  /** Crop to a box on the canvas, mm. */
  cropTo(a: readonly [number, number], b: readonly [number, number]): void;
  uncrop(): void;
  /** The command that adds the traced shapes, or null while there is nothing to add. */
  command(): Command | null;
  close(): void;
  /** What clean-up is running, if any. */
  readonly cleaning: Cleaning | null;
  /** Stop the clean-up that is running. */
  stopCleaning(): void;
  /** Get the background remover, then use it. */
  download(): void;
  addFile(): void;
  readonly cutOut: boolean;
  /** The picture with its background still there. */
  readonly before: CanvasImageSource;
  removeBackground(): void;
  putBack(): void;
  readonly strokeCount: number;
  /** Paint background back in or away: points and radius in mm. */
  paint(keep: boolean, points: readonly (readonly [number, number])[], radius: number): void;
  undoPaint(): void;
  /** Size of the traced picture, in pixels. */
  readonly pixels: readonly [number, number];
  readonly upscaled: boolean;
  /** False when the picture is already as big as the tracer takes. */
  readonly canUpscale: boolean;
  upscale(): void;
  dropUpscale(): void;
}

const within = (a: Rect, b: Rect) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;

function canvasOf(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  return { canvas, ctx };
}

/** Part of the picture as it was opened, at no more than `most` pixels. */
function plain(full: ImageBitmap, of: Rect, most: number): ImageData {
  const k = Math.min(1, Math.sqrt(most / (of.w * of.h)));
  const { canvas, ctx } = canvasOf(of.w * k, of.h * k);
  ctx.drawImage(full, of.x, of.y, of.w, of.h, 0, 0, canvas.width, canvas.height);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

/** A new picture starts from settings that suit it. One whose background went or came back keeps the user's, apart from what the paper decides. */
type Suggest = 'all' | 'some' | 'no';

export function useTrace(onError: (message: string) => void): { state: TraceState | null; open(file: File, around: readonly [number, number] | null): Promise<void> } {
  const [session, setSession] = useState<Session | null>(null);
  const [settings, setSettings] = useState<TraceSettings>(DEFAULT_SETTINGS);
  const [result, setResult] = useState<TraceResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [fade, setFade] = useState(0.4);
  const worker = useRef<Worker | null>(null);
  /** What to do when the worker finishes: a newer picture or newer settings replace older ones still waiting. */
  const waiting = useRef<{ picture: { pixels: ImageData; suggest: Suggest } | null; settings: TraceSettings | null; running: boolean }>({ picture: null, settings: null, running: false });
  const latest = useRef(settings);
  latest.current = settings;
  const suggesting = useRef<Suggest>('no');
  /** How many traced pixels there are to one of the picture's own. */
  const times = useRef(1);
  const cleaner = useCleaner(onError);
  const current = useRef<Session | null>(null);
  current.current = session;

  /** The cropped picture at the size it is traced at. */
  const cut = useMemo(() => {
    if (!session) return null;
    const { full, crop, bigger } = session;
    // Pixels in `image` for each of the picture's own.
    const has = bigger ? bigger.image.width / bigger.of.w : 1;
    const k = Math.min(has, Math.sqrt(MOST_PIXELS / (crop.w * crop.h)));
    const { canvas, ctx } = canvasOf(crop.w * k, crop.h * k);
    const [x, y] = bigger ? [crop.x - bigger.of.x, crop.y - bigger.of.y] : [crop.x, crop.y];
    ctx.drawImage(bigger ? bigger.image : full, x * has, y * has, crop.w * has, crop.h * has, 0, 0, canvas.width, canvas.height);
    return { canvas, pixels: ctx.getImageData(0, 0, canvas.width, canvas.height), perPixel: crop.w / canvas.width };
  }, [session?.full, session?.crop, session?.bigger]);

  /** The mask at that size, before touch-ups. */
  const cutout = session?.cutout ?? null;
  const mask = useMemo(() => (cut && session && cutout ? maskFor(cutout.mask, cutout.of, session.crop, cut.canvas.width, cut.canvas.height) : null), [cut, cutout?.mask]);

  /** What is traced and shown: the cropped picture, with its background cleared if asked. */
  const shown = useMemo(() => {
    if (!cut || !session || !cutout || !mask) return cut;
    const done = clearBackground(cut.pixels, touchUp(mask, session.crop, cutout.strokes));
    const { canvas, ctx } = canvasOf(done.width, done.height);
    const pixels = ctx.createImageData(done.width, done.height);
    pixels.data.set(done.data);
    ctx.putImageData(pixels, 0, 0);
    return { canvas, pixels, perPixel: cut.perPixel };
  }, [cut, mask, cutout?.strokes]);

  const pump = () => {
    const w = waiting.current;
    if (w.running || !worker.current) return;
    let message: ToWorker | null = null;
    if (w.picture) {
      const { width, height, data } = w.picture.pixels;
      message = { kind: 'picture', picture: { width, height, data } };
      suggesting.current = w.picture.suggest;
      w.picture = null;
    } else if (w.settings) {
      message = { kind: 'trace', settings: forEnlarged(w.settings, times.current) };
      w.settings = null;
    }
    if (message) {
      w.running = true;
      worker.current.postMessage(message);
    }
    setBusy(w.running);
  };

  const start = () => {
    if (worker.current) return;
    const made = new Worker(new URL('../trace/worker.ts', import.meta.url), { type: 'module' });
    made.onmessage = (e: MessageEvent<FromWorker>) => {
      const w = waiting.current;
      w.running = false;
      if (e.data.kind === 'ready') {
        // A new picture starts from settings that suit it; a crop keeps the user's.
        if (suggesting.current !== 'no' && !w.picture) {
          const { mode, evenLight, invert, specks } = { ...DEFAULT_SETTINGS, ...suggest(e.data.analysis) };
          const next = suggesting.current === 'all' ? { ...DEFAULT_SETTINGS, mode, evenLight, invert, specks } : { ...latest.current, mode: latest.current.mode === 'silhouette' && !current.current?.cutout ? mode : latest.current.mode, invert, threshold: null, skip: null };
          suggesting.current = 'no';
          latest.current = next;
          setSettings(next);
          w.settings = next;
        } else w.settings ??= latest.current;
      } else if (e.data.kind === 'traced') {
        if (!w.picture) setResult(e.data.result);
      } else onError(`Could not trace: ${e.data.error}`);
      pump();
    };
    made.onerror = (e) => {
      onError(`Could not trace: ${e.message}`);
      stop();
    };
    worker.current = made;
  };
  const stop = () => {
    worker.current?.terminate();
    worker.current = null;
    waiting.current = { picture: null, settings: null, running: false };
    setBusy(false);
  };
  useEffect(() => stop, []);

  const last = useRef<Session | null>(null);
  useEffect(() => {
    if (!shown || !session) return;
    start();
    setResult(null);
    const was = last.current;
    last.current = session;
    let suggest: Suggest = was?.full !== session.full ? 'all' : !was.cutout !== !session.cutout ? 'some' : 'no';
    // One still waiting may have had more to ask for.
    if (suggest !== 'all' && waiting.current.picture) suggest = waiting.current.picture.suggest === 'no' ? suggest : waiting.current.picture.suggest;
    // Colours are found again, so ones picked by their place no longer mean the same.
    if (was?.bigger !== session.bigger && latest.current.skip) {
      latest.current = { ...latest.current, skip: null };
      setSettings(latest.current);
    }
    times.current = Math.max(1, 1 / shown.perPixel);
    waiting.current.settings = null;
    waiting.current.picture = { pixels: shown.pixels, suggest };
    pump();
  }, [shown]);

  const open = async (file: File, around: readonly [number, number] | null) => {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const full = await createImageBitmap(new Blob([bytes], { type: file.type }));
      const dpi = dotsPerInch(bytes);
      // 72 and 96 are what software writes when it doesn't know; a scanner writes 150 or more.
      const scale = dpi !== null && dpi >= 150 ? MM_PER_INCH / dpi : USUAL_SIZE / Math.max(full.width, full.height);
      const [cx, cy] = around ?? [(full.width * scale) / 2, (full.height * scale) / 2];
      stop();
      cleaner.cancel();
      latest.current = DEFAULT_SETTINGS;
      setSettings(DEFAULT_SETTINGS);
      setSession((old) => {
        old?.full.close();
        return { name: file.name || 'Picture', full, crop: { x: 0, y: 0, w: full.width, h: full.height }, cutout: null, bigger: null, scale, cx, cy };
      });
    } catch {
      onError(`Could not read ${file.name || 'the picture'}`);
    }
  };

  const paths = useMemo(() => (result ? tracePaths(result) : null), [result]);
  if (!session || !shown) return { state: null, open };

  const { full, crop, scale, cx, cy } = session;
  const box = { x: cx + (crop.x - full.width / 2) * scale, y: cy + (full.height / 2 - crop.y - crop.h) * scale };
  const overlay: TraceOverlay = { image: shown.canvas, fade, width: shown.canvas.width, height: shown.canvas.height, ...box, scale: scale * shown.perPixel, paths };
  const resize = (k: number) => {
    if (!(k > 0) || !Number.isFinite(k)) return;
    setSession({ ...session, scale: scale * k, cx: box.x + (cx - box.x) * k, cy: box.y + (cy - box.y) * k });
  };
  const px = (x: number) => (x - cx) / scale + full.width / 2;
  const py = (y: number) => full.height / 2 - (y - cy) / scale;
  /** Change the crop. A clean-up made for less than the new crop no longer fits. */
  const recrop = (to: Rect) => {
    cleaner.cancel();
    setSession({ ...session, crop: to, cutout: session.cutout && within(to, session.cutout.of) ? session.cutout : null, bigger: session.bigger && within(to, session.bigger.of) ? session.bigger : null });
  };
  /** Add a finished clean-up, unless the picture was changed or closed meanwhile. */
  const finish = (patch: Partial<Session>) => {
    const now = current.current;
    if (now && now.full === full && now.crop === crop) setSession({ ...now, ...patch });
  };
  const shapes = result?.layers.flatMap((l) => l.shapes) ?? [];
  const state: TraceState = {
    name: session.name,
    settings,
    result,
    busy,
    area: crop,
    cropped: crop.w < full.width || crop.h < full.height,
    width: crop.w * scale,
    height: crop.h * scale,
    fade,
    shapeCount: shapes.length,
    nodeCount: shapes.reduce((n, s) => n + s.pieces.length + (s.closed ? 0 : 1), 0),
    overlay,
    set: (patch) => {
      const next = { ...latest.current, ...patch };
      latest.current = next;
      setSettings(next);
      waiting.current.settings = next;
      pump();
    },
    setFade,
    setWidth: (mm) => resize(mm / (crop.w * scale)),
    setHeight: (mm) => resize(mm / (crop.h * scale)),
    cropTo: (a, b) => {
      const x0 = Math.max(0, Math.floor(Math.min(px(a[0]), px(b[0]))));
      const x1 = Math.min(full.width, Math.ceil(Math.max(px(a[0]), px(b[0]))));
      const y0 = Math.max(0, Math.floor(Math.min(py(a[1]), py(b[1]))));
      const y1 = Math.min(full.height, Math.ceil(Math.max(py(a[1]), py(b[1]))));
      if (x1 - x0 < 8 || y1 - y0 < 8) return onError('Drag a box over the picture');
      recrop({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    },
    uncrop: () => recrop({ x: 0, y: 0, w: full.width, h: full.height }),
    command: () => {
      if (!result || busy) return null;
      const name = session.name.replace(/\.[^.]+$/, '');
      const layers = result.layers
        .filter((l) => l.shapes.length > 0)
        .map((l, i, all) => ({
          name: all.length > 1 ? `${name} ${i + 1}` : name,
          color: l.rgb && all.length > 1 ? inkColour(l.rgb) : undefined,
          ...shapesToSketch(l.shapes, { x: overlay.x, y: overlay.y, scale: overlay.scale, height: overlay.height }),
        }))
        .filter((l) => l.curves.length > 0);
      return layers.length > 0 ? { type: 'importLayers', layers } : null;
    },
    close: () => {
      stop();
      cleaner.cancel();
      full.close();
      last.current = null;
      setSession(null);
      setResult(null);
    },
    cleaning: cleaner.state,
    stopCleaning: cleaner.cancel,
    download: cleaner.download,
    addFile: cleaner.addFile,
    cutOut: cutout !== null,
    before: cut!.canvas,
    removeBackground: () =>
      void cleaner.cutOut(plain(full, crop, MOST_PIXELS)).then((mask) => {
        if (!mask) return;
        const { subject, background } = maskFinds(mask);
        if (!subject) return onError('Nothing stands out from the background');
        if (!background) return onError('No background found');
        finish({ cutout: { mask, of: crop, strokes: [] } });
      }),
    putBack: () => setSession({ ...session, cutout: null }),
    strokeCount: cutout?.strokes.length ?? 0,
    paint: (keep, points, radius) => {
      if (!cutout) return;
      const stroke: Stroke = { keep, radius: radius / scale, points: points.map(([x, y]) => [px(x), py(y)] as const) };
      setSession({ ...session, cutout: { ...cutout, strokes: [...cutout.strokes, stroke] } });
    },
    undoPaint: () => cutout && setSession({ ...session, cutout: { ...cutout, strokes: cutout.strokes.slice(0, -1) } }),
    pixels: [shown.canvas.width, shown.canvas.height],
    upscaled: session.bigger !== null,
    canUpscale: upscaleBy(crop.w, crop.h, MOST_PIXELS) !== null,
    upscale: () => {
      const k = upscaleBy(crop.w, crop.h, MOST_PIXELS);
      if (k === null) return;
      void cleaner.upscale(plain(full, crop, MOST_PIXELS)).then((picture) => {
        if (!picture) return;
        const { canvas, ctx } = canvasOf(picture.width, picture.height);
        const pixels = ctx.createImageData(picture.width, picture.height);
        pixels.data.set(picture.data);
        ctx.putImageData(pixels, 0, 0);
        // Kept no bigger than it can be traced at.
        const { canvas: image, ctx: to } = canvasOf(crop.w * k, crop.h * k);
        to.drawImage(canvas, 0, 0, image.width, image.height);
        finish({ bigger: { image, of: crop } });
      });
    },
    dropUpscale: () => setSession({ ...session, bigger: null }),
  };
  return { state, open };
}

/** A picture colour as a layer colour: pale ones are darkened so their lines show on the light canvas. */
export function inkColour(rgb: readonly [number, number, number]): string {
  const light = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
  const k = light > 150 ? 150 / light : 1;
  return '#' + rgb.map((v) => Math.round(v * k).toString(16).padStart(2, '0')).join('').toUpperCase();
}
