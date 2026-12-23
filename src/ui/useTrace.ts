// A picture being traced: opening it, cropping it, the settings, and keeping
// the preview up to date from the worker. None of it is part of the job until
// the user clicks Trace.

import { useEffect, useMemo, useRef, useState } from 'react';
import { MM_PER_INCH } from '../core/units';
import type { Command } from '../core/commands';
import { dotsPerInch } from '../trace/dpi';
import { shapesToSketch } from '../trace/toSketch';
import { DEFAULT_SETTINGS, suggest, type TraceResult, type TraceSettings } from '../trace/trace';
import type { FromWorker, ToWorker } from '../trace/worker';
import { tracePaths, type TraceOverlay } from '../views/traceOverlay';

export const PICTURE_ACCEPT = '.png,.jpg,.jpeg,.webp,.bmp,.gif';
export const isPicture = (f: File) => f.type.startsWith('image/') && f.type !== 'image/svg+xml';

/** Pictures are traced at up to this many pixels; more adds time, not detail. */
const MOST_PIXELS = 5_000_000;
/** Longest side of a picture that doesn't say its size, mm. */
const USUAL_SIZE = 6 * MM_PER_INCH;

/** Part of the picture, in its own pixels. */
interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface Session {
  readonly name: string;
  readonly full: ImageBitmap;
  readonly crop: Rect;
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
  /** Size of the (cropped) picture, mm. */
  readonly width: number;
  readonly height: number;
  /** Size of a traced pixel, mm. */
  readonly pixel: number;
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
}

export function useTrace(onError: (message: string) => void): { state: TraceState | null; open(file: File, around: readonly [number, number] | null): Promise<void> } {
  const [session, setSession] = useState<Session | null>(null);
  const [settings, setSettings] = useState<TraceSettings>(DEFAULT_SETTINGS);
  const [result, setResult] = useState<TraceResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [fade, setFade] = useState(0.4);
  const worker = useRef<Worker | null>(null);
  /** What to do when the worker finishes: a newer picture or newer settings replace older ones still waiting. */
  const waiting = useRef<{ picture: { pixels: ImageData; fresh: boolean } | null; settings: TraceSettings | null; running: boolean }>({ picture: null, settings: null, running: false });
  const latest = useRef(settings);
  latest.current = settings;
  const fresh = useRef(false);

  /** The cropped picture at the size it is traced at. */
  const cut = useMemo(() => {
    if (!session) return null;
    const { full, crop } = session;
    const k = Math.min(1, Math.sqrt(MOST_PIXELS / (crop.w * crop.h)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(crop.w * k));
    canvas.height = Math.max(1, Math.round(crop.h * k));
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(full, crop.x, crop.y, crop.w, crop.h, 0, 0, canvas.width, canvas.height);
    return { canvas, pixels: ctx.getImageData(0, 0, canvas.width, canvas.height), perPixel: crop.w / canvas.width };
  }, [session?.full, session?.crop]);

  const pump = () => {
    const w = waiting.current;
    if (w.running || !worker.current) return;
    let message: ToWorker | null = null;
    if (w.picture) {
      const { width, height, data } = w.picture.pixels;
      message = { kind: 'picture', picture: { width, height, data } };
      fresh.current = w.picture.fresh;
      w.picture = null;
    } else if (w.settings) {
      message = { kind: 'trace', settings: w.settings };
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
        if (fresh.current && !w.picture) {
          fresh.current = false;
          const next = { ...DEFAULT_SETTINGS, ...suggest(e.data.analysis) };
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

  const lastFull = useRef<ImageBitmap | null>(null);
  useEffect(() => {
    if (!cut || !session) return;
    start();
    setResult(null);
    waiting.current.settings = null;
    waiting.current.picture = { pixels: cut.pixels, fresh: lastFull.current !== session.full };
    lastFull.current = session.full;
    pump();
  }, [cut]);

  const open = async (file: File, around: readonly [number, number] | null) => {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const full = await createImageBitmap(new Blob([bytes], { type: file.type }));
      const dpi = dotsPerInch(bytes);
      // 72 and 96 are what software writes when it doesn't know; a scanner writes 150 or more.
      const scale = dpi !== null && dpi >= 150 ? MM_PER_INCH / dpi : USUAL_SIZE / Math.max(full.width, full.height);
      const [cx, cy] = around ?? [(full.width * scale) / 2, (full.height * scale) / 2];
      stop();
      setSettings(DEFAULT_SETTINGS);
      setSession((old) => {
        old?.full.close();
        return { name: file.name || 'Picture', full, crop: { x: 0, y: 0, w: full.width, h: full.height }, scale, cx, cy };
      });
    } catch {
      onError(`Could not read ${file.name || 'the picture'}`);
    }
  };

  const paths = useMemo(() => (result ? tracePaths(result) : null), [result]);
  if (!session || !cut) return { state: null, open };

  const { full, crop, scale, cx, cy } = session;
  const box = { x: cx + (crop.x - full.width / 2) * scale, y: cy + (full.height / 2 - crop.y - crop.h) * scale };
  const overlay: TraceOverlay = { image: cut.canvas, fade, width: cut.canvas.width, height: cut.canvas.height, ...box, scale: scale * cut.perPixel, paths };
  const resize = (k: number) => {
    if (!(k > 0) || !Number.isFinite(k)) return;
    setSession({ ...session, scale: scale * k, cx: box.x + (cx - box.x) * k, cy: box.y + (cy - box.y) * k });
  };
  const shapes = result?.layers.flatMap((l) => l.shapes) ?? [];
  const state: TraceState = {
    name: session.name,
    settings,
    result,
    busy,
    cropped: crop.w < full.width || crop.h < full.height,
    width: crop.w * scale,
    height: crop.h * scale,
    pixel: overlay.scale,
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
      const px = (x: number) => (x - cx) / scale + full.width / 2;
      const py = (y: number) => full.height / 2 - (y - cy) / scale;
      const x0 = Math.max(0, Math.floor(Math.min(px(a[0]), px(b[0]))));
      const x1 = Math.min(full.width, Math.ceil(Math.max(px(a[0]), px(b[0]))));
      const y0 = Math.max(0, Math.floor(Math.min(py(a[1]), py(b[1]))));
      const y1 = Math.min(full.height, Math.ceil(Math.max(py(a[1]), py(b[1]))));
      if (x1 - x0 < 8 || y1 - y0 < 8) return onError('Drag a box over the picture');
      setSession({ ...session, crop: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } });
    },
    uncrop: () => setSession({ ...session, crop: { x: 0, y: 0, w: full.width, h: full.height } }),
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
      full.close();
      lastFull.current = null;
      setSession(null);
      setResult(null);
    },
  };
  return { state, open };
}

/** A picture colour as a layer colour: pale ones are darkened so their lines show on the light canvas. */
export function inkColour(rgb: readonly [number, number, number]): string {
  const light = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
  const k = light > 150 ? 150 / light : 1;
  return '#' + rgb.map((v) => Math.round(v * k).toString(16).padStart(2, '0')).join('').toUpperCase();
}
