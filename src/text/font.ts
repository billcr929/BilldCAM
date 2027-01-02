// The only file that talks to HarfBuzz, the library browsers use to read fonts
// and place letters. It handles kerning, ligatures, and the joined-up letter
// forms of script fonts. Everything works from the bytes of a font file, so
// nothing is looked up online.
//
// Sizes here are in ems: 1 is the font's own design size.

import type * as HarfBuzz from 'harfbuzzjs';
import type { Vec } from '../core/geometry';
import { contourBounds, type Contour, type Seg } from './outline';

let hb: typeof HarfBuzz | null = null;
let loading: Promise<void> | null = null;

/** Load HarfBuzz, once. Call before openFonts. */
export function loadTextEngine(): Promise<void> {
  loading ??= import('harfbuzzjs').then(
    (m) => {
      hb = m;
    },
    (e: unknown) => {
      loading = null; // let the next call try again
      throw e;
    },
  );
  return loading;
}

/** HarfBuzz rounds letter positions to whole units; this many per em keeps them finer than any font's own grid. */
const UNITS = 1 << 17;

/** One letter shape, placed. */
export interface PlacedGlyph {
  readonly id: number;
  /** Where in the text the character it came from is. */
  readonly index: number;
  /** Ems from the start of the line and up from the baseline. */
  readonly x: number;
  readonly y: number;
}

export interface ShapedLine {
  /** Left to right. */
  readonly glyphs: readonly PlacedGlyph[];
  /** Ems. */
  readonly width: number;
  /** Characters the font can't draw. */
  readonly missing: readonly string[];
}

export interface ShapeOptions {
  /** Extra space after each letter, ems. */
  readonly letterSpacing: number;
  /** OpenType features to turn on, such as `ss01` or `swsh`. */
  readonly features: readonly string[];
}

/** A range a variable font can be set within, such as `wght` 100 to 900. */
export interface FontAxis {
  readonly tag: string;
  readonly min: number;
  readonly default: number;
  readonly max: number;
}

export class FontFace {
  /** Such as "Roboto Slab". */
  readonly family: string;
  /** Such as "Bold Italic". */
  readonly style: string;
  /** 100 (thin) to 900 (black); 400 is regular. */
  readonly weight: number;
  readonly italic: boolean;
  readonly axes: readonly FontAxis[];
  /** Height of a flat capital letter, ems. */
  readonly capHeight: number;
  /** Baseline to baseline, ems. */
  readonly lineHeight: number;
  private readonly font: HarfBuzz.Font;
  private readonly outlines = new Map<number, readonly Contour[]>();

  constructor(
    private readonly lib: typeof HarfBuzz,
    private readonly face: HarfBuzz.Face,
    settings: Readonly<Record<string, number>> = {},
  ) {
    const names = face.listNames();
    const name = (...ids: number[]): string => {
      for (const id of ids) {
        const own = names.filter((n) => n.nameId === id);
        const pick = own.find((n) => n.language.startsWith('en')) ?? own[0];
        const text = pick && face.getName(id, pick.language).trim();
        if (text) return text;
      }
      return '';
    };
    this.family = name(16, 1, 4) || 'Unnamed font';
    this.style = name(17, 2) || 'Regular';

    const os2 = face.referenceTable('OS/2');
    const field = (at: number) => (os2 && os2.length >= at + 2 ? (os2[at]! << 8) | os2[at + 1]! : 0);
    this.axes = Object.values(face.getAxisInfos()).map((a) => ({ tag: a.tag, min: a.min, default: a.default, max: a.max }));
    this.weight = settings.wght ?? (field(4) || 400);
    this.italic = (field(62) & 1) === 1;

    this.font = new lib.Font(face);
    this.font.setScale(UNITS, UNITS);
    const tags = Object.keys(settings);
    if (tags.length) this.font.setVariations(tags.map((tag) => new lib.Variation(tag, settings[tag]!)));

    const { ascender, descender, lineGap } = this.font.hExtents();
    this.lineHeight = (ascender - descender + lineGap) / UNITS || 1.2;
    // Measured, because the height fonts state for themselves is often missing or wrong.
    const h = this.font.nominalGlyph(0x48);
    this.capHeight = (h && contourBounds(this.outline(h))?.maxY) || ascender / UNITS || 0.7;
  }

  /** The same font with its axes set, such as `{ wght: 700 }`. */
  withAxes(settings: Readonly<Record<string, number>>): FontFace {
    return new FontFace(this.lib, this.face, settings);
  }

  /** A letter shape as the font draws it: parts may overlap. Ems, Y up. */
  outline(glyph: number): readonly Contour[] {
    const known = this.outlines.get(glyph);
    if (known) return known;
    const contours: Contour[] = [];
    let segs: Seg[] = [];
    let start: Vec = [0, 0];
    let here: Vec = [0, 0];
    const pt = (x: number, y: number): Vec => [x / UNITS, y / UNITS];
    const close = () => {
      if (here[0] !== start[0] || here[1] !== start[1]) segs.push({ kind: 'line', a: here, b: start });
      if (segs.length) contours.push(segs);
      segs = [];
      here = start;
    };
    const pen = new this.lib.DrawFuncs();
    pen.setMoveToFunc((x, y) => {
      close();
      start = here = pt(x, y);
    });
    pen.setLineToFunc((x, y) => {
      const b = pt(x, y);
      segs.push({ kind: 'line', a: here, b });
      here = b;
    });
    pen.setQuadraticToFunc((cx, cy, x, y) => {
      // The same curve written as a cubic.
      const [a, c, b] = [here, pt(cx, cy), pt(x, y)];
      const third = (p: Vec): Vec => [(p[0] + 2 * c[0]) / 3, (p[1] + 2 * c[1]) / 3];
      segs.push({ kind: 'bezier', a, c1: third(a), c2: third(b), b });
      here = b;
    });
    pen.setCubicToFunc((ax, ay, bx, by, x, y) => {
      const b = pt(x, y);
      segs.push({ kind: 'bezier', a: here, c1: pt(ax, ay), c2: pt(bx, by), b });
      here = b;
    });
    pen.setClosePathFunc(close);
    this.font.drawGlyph(glyph, pen);
    close();
    this.outlines.set(glyph, contours);
    return contours;
  }

  /** Choose and place the letter shapes for one line of text. */
  shape(text: string, { letterSpacing, features }: ShapeOptions): ShapedLine {
    const buffer = new this.lib.Buffer();
    buffer.addText(text);
    buffer.guessSegmentProperties();
    buffer.setLanguage('en'); // otherwise it depends on the computer's own setting
    // Letters set apart are drawn one by one, not as a joined pair such as fi.
    const wanted = [...(letterSpacing === 0 ? [] : ['-liga', '-clig']), ...features].map((f) => this.lib.Feature.fromString(f)).filter((f) => f !== undefined);
    this.lib.shape(this.font, buffer, wanted);

    const found = buffer.getGlyphInfosAndPositions();
    const starts = [...new Set(found.map((g) => g.cluster))].sort((a, b) => a - b);
    const glyphs: PlacedGlyph[] = [];
    const drawn = new Set<number>();
    const failed = new Set<number>();
    let x = 0;
    found.forEach((g, i) => {
      if (g.codepoint === 0) failed.add(g.cluster);
      else if (this.outline(g.codepoint).length) {
        drawn.add(g.cluster);
        glyphs.push({ id: g.codepoint, index: g.cluster, x: x + (g.xOffset ?? 0) / UNITS, y: (g.yOffset ?? 0) / UNITS });
      }
      x += (g.xAdvance ?? 0) / UNITS;
      if (found[i + 1]?.cluster !== g.cluster && i < found.length - 1) x += letterSpacing;
    });

    const missing: string[] = [];
    starts.forEach((from, i) => {
      const chars = text.slice(from, starts[i + 1]);
      // Fonts that hold pictures instead of outlines (emoji) come up blank.
      if (failed.has(from) || (!drawn.has(from) && /[\p{L}\p{N}\p{P}\p{S}]/u.test(chars))) missing.push(chars.trim() || chars);
    });
    return { glyphs, width: x, missing };
  }
}

/**
 * Open a font file (.ttf, .otf, or a .ttc holding several; `only` opens just
 * that one of them). Throws a message fit to show.
 */
export function openFonts(data: Uint8Array, only?: number): FontFace[] {
  if (!hb) throw new Error('Text engine is not loaded');
  const lib = hb;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const kind = data.length >= 12 ? view.getUint32(0) : 0;
  const tag = String.fromCharCode(kind >>> 24, (kind >> 16) & 255, (kind >> 8) & 255, kind & 255);
  if (tag === 'wOFF' || tag === 'wOF2') throw new Error('This is a web font; use the .ttf or .otf version');
  if (kind !== 0x00010000 && tag !== 'OTTO' && tag !== 'true' && tag !== 'ttcf') throw new Error('Not a font file');
  const count = tag === 'ttcf' ? view.getUint32(8) : 1;
  const blob = new lib.Blob(data);
  const faces: FontFace[] = [];
  for (let i = 0; i < Math.min(count, 256); i++) {
    if (only !== undefined && i !== only) continue;
    const face = new lib.Face(blob, i);
    const outlines = ['glyf', 'CFF ', 'CFF2'].some((t) => face.referenceTable(t)?.length);
    if (!face.referenceTable('cmap')?.length || !outlines) continue;
    const opened = new FontFace(lib, face);
    // Variable fonts can start out at their thinnest; browsers start them at regular weight, and so does this.
    const wght = opened.axes.find((a) => a.tag === 'wght');
    faces.push(wght ? opened.withAxes({ wght: Math.max(wght.min, Math.min(wght.max, 400)) }) : opened);
  }
  if (!faces.length) throw new Error('This font has no outlines to cut');
  return faces;
}
