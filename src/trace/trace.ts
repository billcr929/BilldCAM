// The whole job: a picture and some settings in, clean shapes out. Lengths are
// in pixels, Y down, measured from the picture's top left corner.

import { areaOf, evenSteps, outlines, type Field, type Polyline } from './contour';
import { centrelines } from './centreline';
import { fitPieces, type FitOptions, type Piece } from './fit';
import {
  analyse, blur, evenOut, flatten, flattenOn, fringeOf, hasClear, isHardEdged, nearestSwatch, noiseOf, paletteOf, paperColour, sortColours, sparePaper, splitGreys, territories, toGrey,
  type Analysis, type Mix, type Picture, type Rgb, type Swatch,
} from './image';

/** `outline` traces round the ink, `colours` round each colour, `centreline` down the middle of each stroke, `silhouette` round everything that isn't clear. */
export type TraceMode = 'outline' | 'colours' | 'centreline' | 'silhouette';

export interface TraceSettings {
  readonly mode: TraceMode;
  /** Grey level, 0 to 255, that divides ink from paper. Null finds it. */
  readonly threshold: number | null;
  /** The ink is the lighter part. */
  readonly invert: boolean;
  /** Take shadows out of a photo. */
  readonly evenLight: boolean;
  /** How many colours; null finds it. */
  readonly colours: number | null;
  /** Colours to leave out, by place in the palette. Null leaves out the paper. */
  readonly skip: readonly number[] | null;
  /** Trace the picked colours as one, instead of each on its own. */
  readonly together: boolean;
  /** 0 follows every wobble, 100 is smoothest. 50 suits most pictures. */
  readonly smooth: number;
  /** 0 rounds every corner, 100 keeps the slightest one sharp. */
  readonly corners: number;
  /** Shapes smaller than a square this many pixels wide are left out. */
  readonly specks: number;
  readonly square: boolean;
}

export const DEFAULT_SETTINGS: TraceSettings = {
  mode: 'outline',
  threshold: null,
  invert: false,
  evenLight: false,
  colours: null,
  skip: null,
  together: false,
  smooth: 50,
  corners: 60,
  specks: 3,
  square: true,
};

export interface TracedShape {
  readonly closed: boolean;
  readonly pieces: readonly Piece[];
}
export interface TracedLayer {
  /** The palette colour it came from; null for ink. */
  readonly rgb: readonly [number, number, number] | null;
  readonly shapes: readonly TracedShape[];
}
export interface TraceResult {
  readonly layers: readonly TracedLayer[];
  readonly palette: readonly Swatch[];
  /** The colours left out. */
  readonly skipped: readonly number[];
  /** The threshold used, so the slider can show it. */
  readonly threshold: number;
  /** Part of the picture is clear, so it has a silhouette. */
  readonly hasClear: boolean;
  /** The palette colour that stands for the clear part. */
  readonly clearColour: number | null;
}

/** Edges that overshoot by more than this part of their height come from sharpening. */
const SHARPENED = 0.1;

/** Settings that suit a picture, from a look at it. */
export function suggest(a: Analysis): Partial<TraceSettings> {
  return { mode: a.colourful ? 'colours' : 'outline', evenLight: a.uneven, invert: a.lightInk, specks: a.uneven ? 6 : DEFAULT_SETTINGS.specks };
}

/**
 * The same settings for a picture that has been made `times` bigger. Specks
 * keep their size on the art, and the curves may stray by more pixels, since
 * each is smaller: otherwise the trace gets more nodes and no closer to the art.
 */
export function forEnlarged(s: TraceSettings, times: number): TraceSettings {
  return times <= 1 ? s : { ...s, specks: s.specks * times, smooth: s.smooth + 15 * Math.log2(times) };
}

/** A picture being traced. Keeps slow steps whose settings haven't changed. */
export class Tracer {
  readonly width: number;
  readonly height: number;
  readonly analysis: Analysis;
  /** The picture on `paper` if part of it is clear. */
  private readonly rgb: Uint8Array;
  private readonly paper: Rgb | null;
  /** How solid each pixel is, 0 to 255, if part of the picture is clear. */
  private readonly solid: Float32Array | null;
  private readonly grey: Float32Array;
  private evened: Float32Array | null = null;
  private colours: { count: number | null; palette: Swatch[]; mix: Mix; paper: number | null } | null = null;

  constructor(picture: Picture) {
    this.width = picture.width;
    this.height = picture.height;
    const rgb = flatten(picture);
    this.grey = toGrey(rgb);
    this.analysis = analyse(rgb, this.grey, this.width, this.height);
    const clear = hasClear(picture);
    this.paper = clear ? sparePaper(picture) : null;
    this.rgb = this.paper ? flattenOn(picture, this.paper) : rgb;
    this.solid = clear ? Float32Array.from({ length: this.width * this.height }, (_, i) => picture.data[i * 4 + 3]!) : null;
  }

  trace(s: TraceSettings): TraceResult {
    if (s.mode === 'colours') return this.traceColours(s);
    if (s.mode === 'silhouette' && this.solid) return this.traceSilhouette(s, this.solid);
    const grey = s.evenLight ? (this.evened ??= evenOut(this.grey, this.width, this.height)) : this.grey;
    const split = splitGreys(grey);
    const threshold = s.threshold ?? split.threshold;
    const span = Math.max(8, split.light - split.dark);
    // Grey levels become ink: 1 at the usual dark, 0 at the usual light, 0.5 at the threshold.
    const sign = s.invert ? 1 : -1;
    const data = new Float32Array(grey.length);
    for (let i = 0; i < data.length; i++) data[i] = 0.5 + (sign * (grey[i]! - threshold)) / span;
    const noise = noiseOf(grey, this.width, this.height) / span;
    const hard = isHardEdged(grey, split);
    const layer = traceField({ width: this.width, height: this.height, data: blur(data, this.width, this.height, softenBy(s, noise, hard)) }, s, noise, hard);
    return { layers: [{ rgb: null, shapes: layer }], palette: [], skipped: [], threshold, hasClear: this.solid !== null, clearColour: null };
  }

  private traceSilhouette(s: TraceSettings, solid: Float32Array): TraceResult {
    const hard = isHardEdged(solid, { threshold: 128, dark: 0, light: 255 });
    const data = blur(solid.map((v) => v / 255), this.width, this.height, softenBy(s, 0, hard));
    const shapes = traceField({ width: this.width, height: this.height, data }, s, 0, hard);
    return { layers: [{ rgb: null, shapes }], palette: [], skipped: [], threshold: 128, hasClear: true, clearColour: null };
  }

  private traceColours(s: TraceSettings): TraceResult {
    if (!this.colours || this.colours.count !== s.colours) {
      const sharpened = fringeOf(this.rgb, this.width, this.height) > SHARPENED;
      const palette = paletteOf(this.rgb, this.width, this.height, s.colours, sharpened);
      const mix = sortColours(this.rgb, this.width, this.height, palette, sharpened);
      this.colours = { count: s.colours, palette, mix, paper: this.paper ? nearestSwatch(palette, this.paper) : paperColour(mix, palette.length) };
    }
    const { palette, mix, paper } = this.colours;
    const skipped = s.skip ?? (paper === null ? [] : [paper]);
    const picked = palette.map((_, i) => i).filter((i) => !skipped.includes(i));
    const groups = s.together ? (picked.length > 0 ? [picked] : []) : picked.map((i) => [i]);
    let soft = 0;
    let edges = 0;
    for (let i = 0; i < mix.part.length; i++) {
      if (mix.first[i] === mix.second[i]) continue;
      edges++;
      if (mix.part[i]! > 0.15 && mix.part[i]! < 0.85) soft++;
    }
    const hard = soft < edges * 0.06;
    const noise = noiseOf(this.grey, this.width, this.height) / 160;
    const layers: TracedLayer[] = [];
    for (const field of territories(mix, groups, skipped, softenBy(s, noise, hard))) layers.push({ rgb: palette[groups[layers.length]![0]!]!.rgb, shapes: traceField(field, s, noise, hard) });
    return { layers, palette, skipped, threshold: 128, hasClear: this.solid !== null, clearColour: this.paper ? paper : null };
  }
}

/** How soft the edges are, in pixels, from how steeply the field rises across them. */
function softness({ width: w, data }: Field, lines: readonly Polyline[]): number {
  const slopes: number[] = [];
  const total = lines.reduce((n, l) => n + l.xs.length, 0);
  const skip = Math.max(1, Math.floor(total / 5000));
  let k = 0;
  for (const l of lines)
    for (let i = 0; i < l.xs.length; i++) {
      if (k++ % skip) continue;
      const x = Math.floor(l.xs[i]!);
      const y = Math.floor(l.ys[i]!);
      const at = y * w + x;
      if (x < 1 || x > w - 2 || y < 1 || at + w >= data.length) continue;
      slopes.push(Math.hypot(data[at + 1]! - data[at - 1]!, data[at + w]! - data[at - w]!) / 2);
    }
  if (slopes.length === 0) return 0.5;
  slopes.sort((a, b) => a - b);
  const steep = slopes[Math.floor(slopes.length * 0.7)]!;
  return Math.min(4, Math.max(0.3, 0.4 / Math.max(0.05, steep) - 0.35));
}

/** Rough pictures are softened first; pictures with no soft edges need it to lose their stair steps. */
const softenBy = (s: TraceSettings, noise: number, hardEdged: boolean) => Math.max(hardEdged ? 0.85 : 0.35, Math.min(1.6, noise * 14)) * (0.6 + s.smooth / 125);

function traceField(field: Field, s: TraceSettings, noise: number, hardEdged: boolean): TracedShape[] {
  const found = outlines(field).filter((l) => Math.abs(areaOf(l)) >= Math.max(1.5, s.specks * s.specks));
  const soft = softness(field, found);
  const opt: FitOptions = {
    tolerance: (0.28 + (hardEdged ? 0.14 : 0) + Math.min(0.8, noise * 5)) * 2 ** ((s.smooth - 50) / 22),
    corner: 100 - 1.2 * s.corners < 100 && s.corners > 0 ? 100 - 1.2 * s.corners : 180,
    blur: soft * (0.6 + s.corners / 150),
    square: s.square,
  };
  if (s.mode === 'centreline') return centrelines(field, s, opt);
  const shapes: TracedShape[] = [];
  for (const l of found) {
    const pieces = fitPieces(evenSteps(l, 1, true), true, opt);
    if (pieces.length > 0) shapes.push({ closed: true, pieces });
  }
  return shapes;
}
