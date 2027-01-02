// Gets a picture ready to trace: works out what is ink and what is paper,
// evens out shadows in photos, and sorts colours into a short palette.
// Everything here is plain arrays, so it runs in a worker and in tests.

import type { Field } from './contour';

export interface Picture {
  readonly width: number;
  readonly height: number;
  /** Red, green, blue, alpha, 0 to 255, row by row from the top. */
  readonly data: Uint8ClampedArray;
}

export type Rgb = readonly [number, number, number];

/** What the picture looks like, and the settings that suit it. */
export interface Analysis {
  /** True for artwork in colour, false for black and white, greys and photos of drawings. */
  readonly colourful: boolean;
  /** Light and shade across the paper. */
  readonly uneven: boolean;
  /** The ink is lighter than what is around it. */
  readonly lightInk: boolean;
}

/** Whether part of the picture is clear: art saved without a background, or one that was removed. */
export function hasClear(p: Picture): boolean {
  let clear = 0;
  for (let i = 3; i < p.data.length; i += 4) if (p.data[i]! < 128) clear++;
  return clear > p.width * p.height * 0.005;
}

/** Lay the picture over one colour. */
export function flattenOn(p: Picture, paper: Rgb): Uint8Array {
  const n = p.width * p.height;
  const out = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) {
    const a = p.data[i * 4 + 3]! / 255;
    for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(p.data[i * 4 + c]! * a + paper[c]! * (1 - a));
  }
  return out;
}

const PAPERS: readonly Rgb[] = [[255, 255, 255], [0, 0, 0], [255, 0, 255], [0, 255, 0], [0, 255, 255], [255, 255, 0], [0, 0, 255], [255, 0, 0]];

/** A colour for the clear parts that the picture itself doesn't use: a white shirt is not paper. White if it is free. */
export function sparePaper(p: Picture): Rgb {
  const bins = new Uint32Array(4096);
  let solid = 0;
  for (let i = 0; i < p.data.length; i += 4) {
    if (p.data[i + 3]! < 250) continue;
    bins[((p.data[i]! >> 4) << 8) | ((p.data[i + 1]! >> 4) << 4) | (p.data[i + 2]! >> 4)]!++;
    solid++;
  }
  const used: Rgb[] = [];
  bins.forEach((n, k) => n > solid * 0.001 && used.push(toLab([(k >> 8) * 16 + 8, ((k >> 4) & 15) * 16 + 8, (k & 15) * 16 + 8])));
  const room = PAPERS.map((c) => Math.min(...used.map((u) => apart(u, toLab(c)))));
  const free = room.findIndex((r) => r > 40);
  return PAPERS[free >= 0 ? free : room.indexOf(Math.max(...room))]!;
}

/** The palette colour nearest to this one, by eye. */
export function nearestSwatch(palette: readonly Swatch[], rgb: Rgb): number {
  const gaps = palette.map((s) => apart(toLab(s.rgb), toLab(rgb)));
  return gaps.indexOf(Math.min(...gaps));
}

/** Lay the picture over a plain background, so clear parts count as paper. White art goes on black. */
export function flatten(p: Picture): Uint8Array {
  const n = p.width * p.height;
  const out = new Uint8Array(n * 3);
  let clear = 0;
  let solid = 0;
  let light = 0;
  for (let i = 0; i < n; i++) {
    const a = p.data[i * 4 + 3]!;
    if (a < 128) clear++;
    else {
      solid++;
      light += greyOf(p.data[i * 4]!, p.data[i * 4 + 1]!, p.data[i * 4 + 2]!);
    }
  }
  const paper = clear > n * 0.005 && solid > 0 && light / solid > 200 ? 0 : 255;
  for (let i = 0; i < n; i++) {
    const a = p.data[i * 4 + 3]! / 255;
    for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(p.data[i * 4 + c]! * a + paper * (1 - a));
  }
  return out;
}

const greyOf = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

export function toGrey(rgb: Uint8Array): Float32Array {
  const out = new Float32Array(rgb.length / 3);
  for (let i = 0; i < out.length; i++) out[i] = greyOf(rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!);
  return out;
}

/** Gaussian blur, edges repeated. */
export function blur(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma <= 0.05) return src;
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
  const sum = k.reduce((a, b) => a + b, 0);
  for (let i = 0; i < k.length; i++) k[i]! /= sum;
  const mid = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let i = -r; i <= r; i++) v += k[i + r]! * src[y * w + Math.min(w - 1, Math.max(0, x + i))]!;
      mid[y * w + x] = v;
    }
  }
  for (let i = -r; i <= r; i++) {
    const kv = k[i + r]!;
    for (let y = 0; y < h; y++) {
      const from = Math.min(h - 1, Math.max(0, y + i)) * w;
      for (let x = 0; x < w; x++) out[y * w + x]! += kv * mid[from + x]!;
    }
  }
  return out;
}

/** How bright the bare paper is across the picture, from the lightest part of each patch. */
function paperOf(grey: Float32Array, w: number, h: number): { map: Float32Array; cols: number; rows: number; patch: number } {
  const patch = Math.max(8, Math.round(Math.max(w, h) / 48));
  const cols = Math.ceil(w / patch);
  const rows = Math.ceil(h / patch);
  let map = new Float32Array(cols * rows);
  const hist = new Uint32Array(256);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      hist.fill(0);
      let n = 0;
      for (let y = r * patch; y < Math.min(h, (r + 1) * patch); y++)
        for (let x = c * patch; x < Math.min(w, (c + 1) * patch); x++) {
          hist[Math.min(255, Math.max(0, Math.round(grey[y * w + x]!)))]!++;
          n++;
        }
      let left = n * 0.2;
      let v = 255;
      while (v > 0 && left > hist[v]!) left -= hist[v--]!;
      map[r * cols + c] = v;
    }
  }
  // Patches that are mostly ink are much darker than the best paper near them. They take
  // their level from the paper around them, spread inwards until every patch has one.
  const reach = Math.ceil(Math.max(cols, rows) / 5);
  let known = new Float32Array(map.length);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      let max = 0;
      for (let y = Math.max(0, r - reach); y <= Math.min(rows - 1, r + reach); y++) for (let x = Math.max(0, c - reach); x <= Math.min(cols - 1, c + reach); x++) max = Math.max(max, map[y * cols + x]! * (1 - 0.02 * Math.hypot(x - c, y - r)));
      known[r * cols + c] = map[r * cols + c]! >= max * 0.82 ? 1 : 0;
    }
  while (known.some((k) => k === 0)) {
    const next = known.slice();
    const level = map.slice();
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        if (known[r * cols + c]) continue;
        let sum = 0;
        let n = 0;
        for (let y = Math.max(0, r - 2); y <= Math.min(rows - 1, r + 2); y++)
          for (let x = Math.max(0, c - 2); x <= Math.min(cols - 1, c + 2); x++)
            if (known[y * cols + x]) {
              sum += map[y * cols + x]!;
              n++;
            }
        if (n > 0) {
          level[r * cols + c] = sum / n;
          next[r * cols + c] = 1;
        }
      }
    map = level;
    known = next;
  }
  map = blur(map, cols, rows, 1.2) as Float32Array<ArrayBuffer>;
  return { map, cols, rows, patch };
}

/** Take the light and shade out of a photo of a drawing: paper becomes white everywhere. */
export function evenOut(grey: Float32Array, w: number, h: number): Float32Array {
  const { map, cols, rows, patch } = paperOf(grey, w, h);
  const out = new Float32Array(grey.length);
  for (let y = 0; y < h; y++) {
    const fy = Math.min(rows - 1, Math.max(0, (y + 0.5) / patch - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(rows - 1, y0 + 1);
    for (let x = 0; x < w; x++) {
      const fx = Math.min(cols - 1, Math.max(0, (x + 0.5) / patch - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(cols - 1, x0 + 1);
      const top = map[y0 * cols + x0]! * (1 - fx + x0) + map[y0 * cols + x1]! * (fx - x0);
      const low = map[y1 * cols + x0]! * (1 - fx + x0) + map[y1 * cols + x1]! * (fx - x0);
      const paper = Math.max(20, top * (1 - fy + y0) + low * (fy - y0));
      out[y * w + x] = Math.min(255, (grey[y * w + x]! / paper) * 255);
    }
  }
  return out;
}

function histogram(grey: Float32Array): Float64Array {
  const hist = new Float64Array(256);
  for (const v of grey) hist[Math.min(255, Math.max(0, Math.round(v)))]!++;
  return hist;
}

export interface Split {
  /** The grey level halfway between ink and paper, where a soft edge really is. */
  readonly threshold: number;
  /** The usual dark and light levels. */
  readonly dark: number;
  readonly light: number;
}

/** Split greys into dark and light (Otsu), then put the line halfway between the usual level of each. */
export function splitGreys(grey: Float32Array): Split {
  const hist = histogram(grey);
  const n = grey.length;
  let all = 0;
  hist.forEach((c, v) => (all += c * v));
  let best = 127;
  let most = -1;
  let count = 0;
  let sum = 0;
  for (let t = 0; t < 255; t++) {
    count += hist[t]!;
    sum += hist[t]! * t;
    if (count === 0 || count === n) continue;
    const between = count * (n - count) * (sum / count - (all - sum) / (n - count)) ** 2;
    if (between > most) {
      most = between;
      best = t;
    }
  }
  const middle = (from: number, to: number) => {
    let total = 0;
    for (let v = from; v <= to; v++) total += hist[v]!;
    let left = total / 2;
    for (let v = from; v <= to; v++) {
      left -= hist[v]!;
      if (left <= 0) return v;
    }
    return to;
  };
  const dark = middle(0, best);
  const light = middle(best + 1, 255);
  return { threshold: (dark + light) / 2, dark, light };
}

/** How rough flat parts of the picture are, in grey levels (0 for clean artwork). */
export function noiseOf(grey: Float32Array, w: number, h: number): number {
  const hist = new Uint32Array(1024);
  let n = 0;
  const skip = Math.max(1, Math.floor(Math.sqrt((w * h) / 400000)));
  for (let y = 1; y < h - 1; y += skip)
    for (let x = 1; x < w - 1; x += skip) {
      const i = y * w + x;
      const v =
        grey[i - w - 1]! - 2 * grey[i - w]! + grey[i - w + 1]! - 2 * grey[i - 1]! + 4 * grey[i]! - 2 * grey[i + 1]! + grey[i + w - 1]! - 2 * grey[i + w]! + grey[i + w + 1]!;
      hist[Math.min(1023, Math.round(Math.abs(v)))]!++;
      n++;
    }
  // The middle value ignores edges, which are a small part of any picture. 6 undoes the weights above.
  let left = n / 2;
  let v = 0;
  while (v < 1023 && left > hist[v]!) left -= hist[v++]!;
  return v / 0.6745 / 6;
}

/** Every pixel fully dark or fully light: no soft edges to read positions from. */
export function isHardEdged(grey: Float32Array, split: Split): boolean {
  const span = split.light - split.dark;
  if (span < 1) return true;
  let soft = 0;
  let edges = 0;
  for (let i = 1; i < grey.length; i++) {
    const v = grey[i]!;
    if (v > split.dark + span * 0.2 && v < split.light - span * 0.2) soft++;
    if (v < split.threshold !== grey[i - 1]! < split.threshold) edges++;
  }
  return soft < edges * 0.15;
}

const LINEAR = Float64Array.from({ length: 256 }, (_, v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));

/** CIE Lab, where distances match how different colours look. */
export function toLab([r, g, b]: Rgb): Rgb {
  const [lr, lg, lb] = [LINEAR[Math.round(r)]!, LINEAR[Math.round(g)]!, LINEAR[Math.round(b)]!];
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * lr + 0.3576 * lg + 0.1805 * lb) / 0.95047);
  const y = f(0.2126 * lr + 0.7152 * lg + 0.0722 * lb);
  const z = f((0.0193 * lr + 0.1192 * lg + 0.9505 * lb) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
const apart = (a: Rgb, b: Rgb) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export interface Swatch {
  readonly rgb: Rgb;
  /** Part of the picture it covers, 0 to 1. */
  readonly share: number;
}

/** Colours closer than this look like the same ink. */
const SAME = 13;
const MOST_COLOURS = 16;

/** How far past a colour a fringe may go, as a part of the way to the colour across the edge. */
const FRINGE_PAST = 0.4;

/** Is this colour a blend of two of the sure colours, or a little past one of them, and not itself one of them? */
function isFringe(rgb: Rgb, sure: readonly Swatch[], blends = true): boolean {
  const lab = toLab(rgb);
  if (sure.some((s) => apart(toLab(s.rgb), lab) < 5)) return false;
  for (const { rgb: a } of sure)
    for (const { rgb: b } of sure) {
      if (a === b) continue;
      for (let k = blends ? -0.5 : 0.05; k <= FRINGE_PAST + 0.001; k += 0.05) if (Math.hypot(...[0, 1, 2].map((c) => rgb[c]! - Math.min(255, Math.max(0, a[c]! + k * (a[c]! - b[c]!))))) < 30) return true;
    }
  return false;
}

/**
 * The picture's main colours, most common first. `count` asks for that many;
 * null picks as many as are clearly different.
 */
export function paletteOf(rgb: Uint8Array, w: number, h: number, count: number | null, sharpened = false, reach = 1): Swatch[] {
  // In a sharpened picture, colours of wide areas are sure; what is only seen in thin parts may be a fringe on them.
  const sure = sharpened && reach === 1 ? paletteOf(rgb, w, h, null, true, 4) : [];
  // Count colours in flat places only, so blends along edges don't become colours of their own.
  const bins = new Map<number, { n: number; r: number; g: number; b: number }>();
  let flat = 0;
  const skip = Math.max(1, Math.floor(Math.sqrt((w * h) / 600000)));
  const gather = (most: number, by: number) => {
    // Fringes are flat along their length and a few pixels wide, so a sharpened picture is checked further out.
    const near = [by, -by, by * w, -by * w, ...(by > 1 ? [1, -1, w, -w, by * w + by, by * w - by, -by * w + by, -by * w - by] : [])].map((o) => o * 3);
    for (let y = by; y < h - by; y += skip)
      for (let x = by; x < w - by; x += skip) {
        const i = (y * w + x) * 3;
        let range = 0;
        for (const o of near) for (let c = 0; c < 3; c++) range = Math.max(range, Math.abs(rgb[i + o + c]! - rgb[i + c]!));
        if (range > most) continue;
        const [r, g, b] = [rgb[i]!, rgb[i + 1]!, rgb[i + 2]!];
        const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        const bin = bins.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
        bin.n++;
        bin.r += r;
        bin.g += g;
        bin.b += b;
        bins.set(key, bin);
        flat++;
      }
  };
  gather(24, reach);
  if (flat === 0) gather(255, 1);
  if (flat === 0) return [];

  for (const [key, b] of sure.length > 1 ? bins : []) {
    if (!isFringe([b.r / b.n, b.g / b.n, b.b / b.n], sure)) continue;
    bins.delete(key);
    flat -= b.n;
  }

  interface Group {
    n: number;
    rgb: Rgb;
    lab: Rgb;
  }
  let groups: Group[] = [...bins.values()]
    .map((b) => ({ n: b.n, rgb: [b.r / b.n, b.g / b.n, b.b / b.n] as Rgb }))
    .map((g) => ({ ...g, lab: toLab(g.rgb) }))
    .sort((a, b) => b.n - a.n);
  const join = (a: Group, b: Group): Group => {
    const n = a.n + b.n;
    const mix: Rgb = [0, 1, 2].map((c) => (a.rgb[c]! * a.n + b.rgb[c]! * b.n) / n) as unknown as Rgb;
    return { n, rgb: mix, lab: toLab(mix) };
  };
  // Gather near-identical shades onto the commonest ones first, which keeps the next part small.
  const seeds: Group[] = [];
  for (const g of groups) {
    let near = -1;
    let gap = 4;
    seeds.forEach((s, i) => {
      const d = apart(s.lab, g.lab);
      if (d < gap) [near, gap] = [i, d];
    });
    if (near >= 0) seeds[near] = join(seeds[near]!, g);
    else seeds.push(g);
  }
  groups = seeds.sort((a, b) => b.n - a.n).slice(0, 120);
  // Then merge the closest pair again and again. Small groups go more easily than large ones.
  const cost = (a: Group, b: Group) => apart(a.lab, b.lab) * Math.sqrt(Math.min(1, (Math.min(a.n, b.n) / flat) * 250));
  while (groups.length > 1) {
    let least = Infinity;
    let pair: [number, number] = [0, 1];
    for (let i = 0; i < groups.length; i++)
      for (let j = i + 1; j < groups.length; j++) {
        const c = cost(groups[i]!, groups[j]!);
        if (c < least) [least, pair] = [c, [i, j]];
      }
    if (count === null ? groups.length <= MOST_COLOURS && least >= SAME : groups.length <= count) break;
    const joined = join(groups[pair[0]]!, groups[pair[1]]!);
    groups = groups.filter((_, i) => i !== pair[0] && i !== pair[1]);
    groups.push(joined);
  }
  const found: Swatch[] = groups.sort((a, b) => b.n - a.n).map((g) => ({ rgb: g.rgb.map(Math.round) as unknown as Rgb, share: g.n / flat }));
  // Thin parts cast fringes too, which only shows once their own colour is known.
  const isSure = (s: Swatch) => sure.some((o) => apart(toLab(o.rgb), toLab(s.rgb)) < SAME);
  return sure.length > 1 && count === null ? found.filter((s) => isSure(s) || !isFringe(s.rgb, found.filter((o) => o !== s), false)) : found;
}

/**
 * How far colours shoot past their own level beside an edge, as a part of the
 * edge's height: 0 for plain artwork, 0.1 to 0.3 for a picture that has been
 * sharpened, which leaves a thin bright or dark fringe along every edge.
 */
export function fringeOf(rgb: Uint8Array, w: number, h: number): number {
  const found: number[] = [];
  const STEP = 60;
  const look = (at: number, by: number) => {
    // An edge between `at` and three pixels before it, then a fringe, then a flat part.
    const flat = [7, 8, 9].map((k) => rgb[at + by * k * 3]!);
    const level = (flat[0]! + flat[1]! + flat[2]!) / 3;
    if (Math.max(...flat) - Math.min(...flat) > 5) return;
    const rise = level - rgb[at - by * 9]!;
    // Next to black or white there is no room for a fringe to show.
    if (Math.abs(rise) < STEP || (rise > 0 ? level > 225 : level < 30)) return;
    let past = 0;
    for (let k = 0; k <= 4; k++) past = Math.max(past, (rgb[at + by * k * 3]! - level) * Math.sign(rise));
    found.push(past / Math.abs(rise));
  };
  const skip = Math.max(1, Math.floor(h / 400));
  // Each of red, green and blue on its own: two colours can be equally bright.
  for (let y = 0; y < h; y += skip)
    for (let x = 10; x < w - 10; x++)
      for (let c = 0; c < 3; c++) {
        const i = (y * w + x) * 3 + c;
        if (Math.abs(rgb[i]! - rgb[i - 3]!) < STEP / 2) continue;
        look(i, 1);
        look(i - 3, -1);
      }
  if (found.length < 40) return 0;
  found.sort((a, b) => a - b);
  return found[Math.floor(found.length / 2)]!;
}

/** For each pixel, the one or two palette colours it is made of and how much of the first. */
export interface Mix {
  readonly width: number;
  readonly height: number;
  readonly first: Uint8Array;
  readonly second: Uint8Array;
  /** 0 to 1: how much of the pixel is `first`. */
  readonly part: Float32Array;
}

/**
 * Sort every pixel into the palette. A pixel on an edge is a blend of the
 * colours either side, not a colour of its own: black on white gives no thin
 * grey outline even when grey is in the palette. With `sharpened`, a pixel may
 * also lie past one of the two colours: the bright fringe where skin meets
 * black is skin, not a thin line of white.
 */
export function sortColours(rgb: Uint8Array, w: number, h: number, palette: readonly Swatch[], sharpened = false): Mix {
  const n = w * h;
  const labs = palette.map((s) => toLab(s.rgb));
  const nearest = new Int16Array(32768).fill(-1);
  const near = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const key = ((rgb[i * 3]! >> 3) << 10) | ((rgb[i * 3 + 1]! >> 3) << 5) | (rgb[i * 3 + 2]! >> 3);
    let k = nearest[key]!;
    if (k < 0) {
      const lab = toLab([((key >> 10) << 3) + 4, (((key >> 5) & 31) << 3) + 4, ((key & 31) << 3) + 4]);
      let gap = Infinity;
      labs.forEach((l, j) => {
        const d = apart(l, lab);
        if (d < gap) [k, gap] = [j, d];
      });
      nearest[key] = k;
    }
    near[i] = k;
  }
  const first = Uint8Array.from(near);
  const second = Uint8Array.from(near);
  const part = new Float32Array(n).fill(1);
  /** How far to look for the colours a pixel is made of. Fringes push solid colour further away. */
  const REACH = sharpened ? 6 : 3;
  const PAST = sharpened ? FRINGE_PAST : 0;
  // A pixel whose neighbours are all its own colour is surely that colour.
  const solid = new Uint8Array(n);
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const k = near[i];
      if (near[i - 1] === k && near[i + 1] === k && near[i - w] === k && near[i + w] === k && near[i - w - 1] === k && near[i - w + 1] === k && near[i + w - 1] === k && near[i + w + 1] === k) solid[i] = 1;
    }
  if (sharpened) {
    // Two fringes meeting in a tight corner can look solid. A solid place has to be wider than that to count.
    for (let again = 0; again < 2; again++) {
      const was = solid.slice();
      for (let y = 1; y < h - 1; y++)
        for (let x = 1; x < w - 1; x++) {
          const i = y * w + x;
          if (!(was[i - 1] && was[i + 1] && was[i - w] && was[i + w] && was[i - w - 1] && was[i - w + 1] && was[i + w - 1] && was[i + w + 1])) solid[i] = 0;
        }
    }
  }
  // 3: seen as a solid pixel nearby; 2: as an edge pixel of just that colour; 1: only as the nearest match.
  const seen = new Uint8Array(palette.length);
  const DOUBT = [0, 75, 25, 0] as const;
  /** How much agreeing with the pixels around it counts, and how much worse a fringe may fit its new colours. */
  const AGREE = 40;
  const FRINGE = 45;
  const banned = new Uint8Array(n);
  const matches = (j: number, k: number) => {
    const c = palette[k]!.rgb;
    return Math.abs(rgb[j * 3]! - c[0]) + Math.abs(rgb[j * 3 + 1]! - c[1]) + Math.abs(rgb[j * 3 + 2]! - c[2]) < 45;
  };
  /** Find the blend that explains pixel `i` best, and how badly it fits. `not` is a colour it may not use. */
  const explain = (i: number, not: number, around: Float32Array | null): number => {
    const x = i % w;
    const y = (i - x) / w;
    const about: number[] = [];
    seen.fill(0);
    for (let yy = Math.max(0, y - REACH); yy <= Math.min(h - 1, y + REACH); yy++)
      for (let xx = Math.max(0, x - REACH); xx <= Math.min(w - 1, x + REACH); xx++) {
        const j = yy * w + xx;
        const k = near[j]!;
        if (k === not) continue;
        if (!seen[k]) about.push(k);
        if (seen[k]! < 3) seen[k] = Math.max(seen[k]!, solid[j] ? 3 : matches(j, k) ? 2 : 1);
      }
    const px = [rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!] as const;
    let best = Infinity;
    for (let a = 0; a < about.length; a++)
      for (let b = a + 1; b < about.length; b++) {
        const ca = palette[about[a]!]!.rgb;
        const cb = palette[about[b]!]!.rgb;
        const d = [ca[0] - cb[0], ca[1] - cb[1], ca[2] - cb[2]] as const;
        const l2 = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
        const t = Math.min(1, Math.max(0, ((px[0] - cb[0]) * d[0] + (px[1] - cb[1]) * d[1] + (px[2] - cb[2]) * d[2]) / l2));
        let off = Math.hypot(px[0] - cb[0] - d[0] * t, px[1] - cb[1] - d[1] * t, px[2] - cb[2] - d[2] * t);
        if (PAST > 0 && (t === 0 || t === 1)) {
          // Try further along the same line, stopping where a colour channel runs out of room.
          const from = t === 1 ? ca : cb;
          const way = t === 1 ? 1 : -1;
          for (let k = 0.05; k <= PAST + 0.001; k += 0.05) {
            let sum = 0;
            for (let c = 0; c < 3; c++) sum += (px[c]! - Math.min(255, Math.max(0, from[c]! + way * k * d[c]!))) ** 2;
            off = Math.min(off, Math.sqrt(sum) + k * 20);
          }
        }
        // Close calls go to the pair furthest apart: a grey between black and white is a blend of them.
        // Colours seen nearby only as edge pixels may just be blends too, so they have to fit clearly better.
        const doubt = DOUBT[seen[about[a]!]!]! + DOUBT[seen[about[b]!]!]!;
        // And to the colours the pixels around it came out as.
        const alone = around ? AGREE * (1 - t * around[about[a]!]! - (1 - t) * around[about[b]!]!) : 0;
        const score = off - Math.sqrt(l2) * 0.06 + doubt + alone;
        if (score < best) {
          best = score;
          first[i] = about[a]!;
          second[i] = about[b]!;
          part[i] = t;
        }
      }
    return best;
  };
  const cost = new Float32Array(n);
  for (let i = 0; i < n; i++) if (!solid[i]) cost[i] = explain(i, -1, null);
  if (sharpened) {
    settle();
    dropFringes();
    settle();
  }
  return { width: w, height: h, first, second, part };

  /** Look again at each unsure pixel, leaning towards what the pixels around it came out as. */
  function settle() {
    const was = { first: first.slice(), second: second.slice(), part: part.slice() };
    const share = new Float32Array(palette.length);
    for (let i = 0; i < n; i++) {
      if (solid[i] || banned[i]) continue;
      const x = i % w;
      const y = (i - x) / w;
      share.fill(0);
      let count = 0;
      for (let yy = Math.max(0, y - 2); yy <= Math.min(h - 1, y + 2); yy++)
        for (let xx = Math.max(0, x - 2); xx <= Math.min(w - 1, x + 2); xx++) {
          const j = yy * w + xx;
          share[was.first[j]!]! += was.part[j]!;
          share[was.second[j]!]! += 1 - was.part[j]!;
          count++;
        }
      for (let k = 0; k < share.length; k++) share[k]! /= count;
      cost[i] = explain(i, -1, share);
    }
  }

  /** Patches with no solid middle, that the colours around them explain nearly as well, are fringes. */
  function dropFringes() {
    const main = new Uint8Array(n);
    for (let i = 0; i < n; i++) main[i] = part[i]! >= 0.5 ? first[i]! : second[i]!;
    const done = new Uint8Array(n);
    for (let start = 0; start < n; start++) {
      if (done[start] || solid[start]) continue;
      const k = main[start]!;
      const patch = [start];
      done[start] = 1;
      let real = false;
      for (let at = 0; at < patch.length; at++) {
        const i = patch[at]!;
        if (solid[i]) real = true;
        const x = i % w;
        for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
          if (j < 0 || j >= n || done[j] || main[j] !== k) continue;
          done[j] = 1;
          patch.push(j);
        }
      }
      if (real) continue;
      const old = patch.map((i) => [first[i]!, second[i]!, part[i]!] as const);
      let more = 0;
      for (const i of patch) more += Math.min(200, explain(i, k, null)) - cost[i]!;
      if (more / patch.length < FRINGE) for (const i of patch) banned[i] = 1;
      else
        patch.forEach((i, at) => {
          [first[i], second[i], part[i]] = old[at]!;
        });
    }
  }
}

/** The colour round the picture's rim, when one colour takes up most of it: the paper. */
export function paperColour({ width: w, height: h, first }: Mix, colours: number): number | null {
  const counts = new Array<number>(colours).fill(0);
  for (let x = 0; x < w; x++) for (const i of [x, (h - 1) * w + x]) counts[first[i]!]!++;
  for (let y = 0; y < h; y++) for (const i of [y * w, y * w + w - 1]) counts[first[i]!]!++;
  const most = Math.max(...counts);
  return most > (w + h) * 2 * 0.6 ? counts.indexOf(most) : null;
}

/** How much of each pixel is any of the picked colours. */
export function coverageOf(mix: Mix, picked: ReadonlySet<number>): Field {
  const data = new Float32Array(mix.part.length);
  for (let i = 0; i < data.length; i++) {
    const a = picked.has(mix.first[i]!) ? mix.part[i]! : 0;
    const b = picked.has(mix.second[i]!) ? 1 - mix.part[i]! : 0;
    data[i] = a + b;
  }
  return { width: mix.width, height: mix.height, data };
}

/**
 * One field per colour (or group of colours) that share their boundaries: each
 * is above 0.5 where that colour outweighs every other, so neighbours meet
 * along one line with no gap or overlap. `rest` are the colours left out.
 */
export function* territories(mix: Mix, groups: readonly (readonly number[])[], rest: readonly number[], sigma: number): Generator<Field> {
  const { width, height } = mix;
  const n = width * height;
  const share = (g: readonly number[]) => blur(coverageOf(mix, new Set(g)).data, width, height, sigma);
  const top = new Float32Array(n);
  const next = new Float32Array(n);
  const owner = new Int16Array(n).fill(-1);
  [...groups, ...rest.map((k) => [k])].forEach((g, k) => {
    const v = share(g);
    for (let i = 0; i < n; i++) {
      if (v[i]! > top[i]!) {
        next[i] = top[i]!;
        top[i] = v[i]!;
        owner[i] = k;
      } else if (v[i]! > next[i]!) next[i] = v[i]!;
    }
  });
  for (let k = 0; k < groups.length; k++) {
    const data = share(groups[k]!);
    for (let i = 0; i < n; i++) data[i] = 0.5 + (data[i]! - (owner[i] === k ? next[i]! : top[i]!)) / 2;
    yield { width, height, data };
  }
}

/** Look the picture over and say which settings suit it. */
export function analyse(rgb: Uint8Array, grey: Float32Array, w: number, h: number): Analysis {
  // Colour: a fair part of the picture away from grey, once paper that is only a little cream is allowed for.
  let coloured = 0;
  const skip = Math.max(1, Math.floor((w * h) / 200000));
  let looked = 0;
  for (let i = 0; i < w * h; i += skip) {
    const [r, g, b] = [rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!];
    if (Math.max(r, g, b) - Math.min(r, g, b) > 60) coloured++;
    looked++;
  }
  // One coloured ink on plain paper still traces best as ink and paper.
  const colourful = coloured > looked * 0.01 && paletteOf(rgb, w, h, null).filter((s) => s.share > 0.003).length > 2;

  // Light and shade: the paper's level drifts across the picture without sharp steps.
  const { map, cols, rows } = paperOf(grey, w, h);
  const levels = [...map].sort((a, b) => a - b);
  const lowest = levels[Math.floor(levels.length * 0.05)]!;
  const highest = levels[Math.floor(levels.length * 0.95)]!;
  let steps = 0;
  for (let r = 0; r < rows; r++) for (let c = 1; c < cols; c++) if (Math.abs(map[r * cols + c]! - map[r * cols + c - 1]!) > 30) steps++;
  const uneven = !colourful && highest - lowest > 18 && highest > 90 && steps < cols * rows * 0.05;

  // Ink is the lighter part when most of the picture's rim is dark.
  const { threshold } = splitGreys(uneven ? evenOut(grey, w, h) : grey);
  let dark = 0;
  let rim = 0;
  for (let x = 0; x < w; x++) for (const y of [0, h - 1]) (rim++, grey[y * w + x]! < threshold && dark++);
  for (let y = 0; y < h; y++) for (const x of [0, w - 1]) (rim++, grey[y * w + x]! < threshold && dark++);
  return { colourful, uneven, lightInk: !uneven && dark > rim * 0.6 };
}
