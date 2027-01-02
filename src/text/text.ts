// Text to outlines ready to cut: lines of text are laid out, every letter's
// outline is placed, and whatever overlaps is joined into one shape. The
// result can go into the sketch like anything else that is drawn.

import { apply, rotateAbout } from '../core/editCommands';
import { add, sub, type Box, type Vec } from '../core/geometry';
import type { AddCurves, CurveInput, PointInput } from '../core/sketchCommands';
import type { FontFace } from './font';
import { cleanOutlines, contourBounds, type Contour, type Seg } from './outline';

export interface TextOptions {
  /** Height of the capital letters, mm. */
  readonly height: number;
  /** Which part of each line sits at x = 0. Left when not given. */
  readonly align?: 'left' | 'center' | 'right';
  /** Extra space between letters, mm; less than 0 moves them closer. */
  readonly letterSpacing?: number;
  /** Distance between lines, as a multiple of the font's own. 1 when not given. */
  readonly lineSpacing?: number;
  /** OpenType features to turn on, such as `ss01` or `swsh`. */
  readonly features?: readonly string[];
}

export interface TextOutline {
  /**
   * Closed, never overlapping: outer edges counter-clockwise, holes clockwise,
   * in the order the letters are read. mm, with the first line's baseline at y = 0.
   */
  readonly contours: readonly Contour[];
  /** The box round the letters themselves, mm. */
  readonly bounds: Box;
  /** Characters the font can't draw. They are left out. */
  readonly missing: readonly string[];
}

/** Outlines of some text. Returns why it can't, as text. */
export function textOutline(font: FontFace, text: string, o: TextOptions): TextOutline | string {
  const { height, align = 'left', letterSpacing = 0, lineSpacing = 1, features = [] } = o;
  if (!(height > 0 && Number.isFinite(height))) return 'Text height must be more than zero';
  if (!(lineSpacing > 0 && Number.isFinite(lineSpacing))) return 'Line spacing must be more than zero';
  if (!Number.isFinite(letterSpacing)) return 'Not a number';

  const em = height / font.capHeight;
  const missing = new Set<string>();
  const placed: Contour[] = [];
  const boxes: Box[] = [];
  text.split(/\r\n|[\n\r\u2028\u2029]/).forEach((raw, row) => {
    // Spaces at the end would throw off centred and right-aligned lines.
    const line = raw.replace(/\t/g, '    ').replace(/\p{Cc}/gu, '').trimEnd();
    if (!line) return;
    const shaped = font.shape(line, { letterSpacing: letterSpacing / em, features });
    for (const m of shaped.missing) missing.add(m);
    const left = align === 'left' ? 0 : align === 'right' ? -shaped.width : -shaped.width / 2;
    const down = row * font.lineHeight * lineSpacing;
    for (const g of shaped.glyphs) {
      const move = ([x, y]: Vec): Vec => [(x + g.x + left) * em, (y + g.y - down) * em];
      const letter = font.outline(g.id).map((c) => c.map((s) => moveSeg(s, move)));
      const box = contourBounds(letter);
      if (box) boxes.push(box);
      placed.push(...letter);
    }
  });

  const contours = inReadingOrder(cleanOutlines(placed, Math.max(0.002, height / 5000)), boxes, height);
  const bounds = contourBounds(contours);
  if (!bounds) return missing.size ? `The font has no ${[...missing].join(' ')}` : 'No text';
  return { contours, bounds, missing: [...missing] };
}

/**
 * Sort outlines by the first letter each touches, so the same wording gives
 * the same order at any size or spacing.
 */
function inReadingOrder(contours: readonly Contour[], letters: readonly Box[], height: number): Contour[] {
  const slack = height / 100;
  return contours
    .map((contour) => {
      const b = contourBounds([contour])!;
      const inside = letters.findIndex((l) => b.minX >= l.minX - slack && b.maxX <= l.maxX + slack && b.minY >= l.minY - slack && b.maxY <= l.maxY + slack);
      const touching = letters.findIndex((l) => b.minX < l.maxX && b.maxX > l.minX && b.minY < l.maxY && b.maxY > l.minY);
      return { contour, b, letter: inside >= 0 ? inside : touching };
    })
    .sort((p, q) => {
      if (p.letter !== q.letter) return p.letter - q.letter;
      const dx = p.b.minX - q.b.minX;
      return Math.abs(dx) > slack ? dx : p.b.minY - q.b.minY;
    })
    .map((x) => x.contour);
}

/**
 * Put text in the drawing: the anchor point of its box (0 to 1 across and up)
 * lands on `at`, and it turns about that point.
 */
export function placeText(o: TextOutline, at: Vec, anchor: { readonly fx: number; readonly fy: number }, angle: number): Contour[] {
  const { minX, minY, maxX, maxY } = o.bounds;
  const m = rotateAbout([0, 0], angle);
  const [x, y] = [minX + anchor.fx * (maxX - minX), minY + anchor.fy * (maxY - minY)];
  const move = (p: Vec): Vec => add(at, apply(m, sub(p, [x, y])));
  return o.contours.map((c) => c.map((s) => moveSeg(s, move)));
}

function moveSeg(s: Seg, move: (p: Vec) => Vec): Seg {
  if (s.kind === 'line') return { kind: 'line', a: move(s.a), b: move(s.b) };
  return { kind: 'bezier', a: move(s.a), c1: move(s.c1), c2: move(s.c2), b: move(s.b) };
}

/** Outlines as sketch geometry, for the `addCurves` and `importSketch` commands. */
export function sketchInput(contours: readonly Contour[]): Pick<AddCurves, 'points' | 'curves'> {
  const points: PointInput[] = [];
  const curves: CurveInput[] = [];
  const put = ([x, y]: Vec) => points.push({ x, y }) - 1;
  for (const c of contours) {
    const first = points.length;
    let a = put(c[0]!.a);
    c.forEach((s, i) => {
      const [c1, c2] = s.kind === 'bezier' ? [put(s.c1), put(s.c2)] : [0, 0];
      const b = i === c.length - 1 ? first : put(s.b);
      curves.push(s.kind === 'line' ? { kind: 'line', a, b } : { kind: 'bezier', a, c1, c2, b });
      a = b;
    });
  }
  return { points, curves };
}
