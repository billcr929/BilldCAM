// Text to outlines ready to cut: lines of text are laid out, every letter's
// outline is placed, and whatever overlaps is joined into one shape. The
// result can go into the sketch like anything else that is drawn.

import type { Box, Vec } from '../core/geometry';
import type { AddCurves, CurveInput, PointInput } from '../core/sketchCommands';
import type { FontFace } from './font';
import { cleanOutlines, contourBounds, type Contour, type Seg } from './outline';

export interface TextOptions {
  /** Height of the capital letters, mm. */
  readonly height: number;
  /** Which part of each line sits at `at`. Left when not given. */
  readonly align?: 'left' | 'center' | 'right';
  /** Where the first line's baseline is. 0, 0 when not given. */
  readonly at?: Vec;
  /** Turn counter-clockwise about `at`, degrees. */
  readonly angle?: number;
  /** Extra space between letters, mm; less than 0 moves them closer. */
  readonly letterSpacing?: number;
  /** Distance between lines, as a multiple of the font's own. 1 when not given. */
  readonly lineSpacing?: number;
  /** OpenType features to turn on, such as `ss01` or `swsh`. */
  readonly features?: readonly string[];
}

export interface TextOutline {
  /** Closed, never overlapping: outer edges counter-clockwise, holes clockwise. mm. */
  readonly contours: readonly Contour[];
  /** The box round the letters themselves, mm. */
  readonly bounds: Box;
  /** Characters the font can't draw. They are left out. */
  readonly missing: readonly string[];
}

/** Outlines of some text. Returns why it can't, as text. */
export function textOutline(font: FontFace, text: string, o: TextOptions): TextOutline | string {
  const { height, align = 'left', at = [0, 0], angle = 0, letterSpacing = 0, lineSpacing = 1, features = [] } = o;
  if (!(height > 0 && Number.isFinite(height))) return 'Text height must be more than zero';
  if (!(lineSpacing > 0 && Number.isFinite(lineSpacing))) return 'Line spacing must be more than zero';
  if (![letterSpacing, angle, ...at].every(Number.isFinite)) return 'Not a number';

  const em = height / font.capHeight;
  const turn = (angle * Math.PI) / 180;
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const missing = new Set<string>();
  const placed: Contour[] = [];
  text.split(/\r\n|[\n\r\u2028\u2029]/).forEach((raw, row) => {
    // Spaces at the end would throw off centred and right-aligned lines.
    const line = raw.replace(/\t/g, '    ').replace(/\p{Cc}/gu, '').trimEnd();
    if (!line) return;
    const shaped = font.shape(line, { letterSpacing: letterSpacing / em, features });
    for (const m of shaped.missing) missing.add(m);
    const left = align === 'left' ? 0 : align === 'right' ? -shaped.width : -shaped.width / 2;
    const down = row * font.lineHeight * lineSpacing;
    for (const g of shaped.glyphs) {
      const move = ([x, y]: Vec): Vec => {
        const [u, v] = [(x + g.x + left) * em, (y + g.y - down) * em];
        return [at[0] + u * cos - v * sin, at[1] + u * sin + v * cos];
      };
      for (const c of font.outline(g.id)) placed.push(c.map((s) => moveSeg(s, move)));
    }
  });

  const contours = cleanOutlines(placed, Math.max(0.002, height / 5000));
  const bounds = contourBounds(contours);
  if (!bounds) return missing.size ? `The font has no ${[...missing].join(' ')}` : 'No text';
  return { contours, bounds, missing: [...missing] };
}

function moveSeg(s: Seg, move: (p: Vec) => Vec): Seg {
  if (s.kind === 'line') return { kind: 'line', a: move(s.a), b: move(s.b) };
  return { kind: 'bezier', a: move(s.a), c1: move(s.c1), c2: move(s.c2), b: move(s.b) };
}

/** Outlines as sketch geometry, for the `addCurves` and `importSketch` commands. */
export function sketchInput(contours: readonly Contour[]): Pick<AddCurves, 'points' | 'curves'> {
  const points: PointInput[] = [];
  const curves: CurveInput[] = [];
  const add = ([x, y]: Vec) => points.push({ x, y }) - 1;
  for (const c of contours) {
    const first = points.length;
    let a = add(c[0]!.a);
    c.forEach((s, i) => {
      const [c1, c2] = s.kind === 'bezier' ? [add(s.c1), add(s.c2)] : [0, 0];
      const b = i === c.length - 1 ? first : add(s.b);
      curves.push(s.kind === 'line' ? { kind: 'line', a, b } : { kind: 'bezier', a, c1, c2, b });
      a = b;
    });
  }
  return { points, curves };
}
