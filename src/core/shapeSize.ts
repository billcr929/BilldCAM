// The size of what is selected, as shown in the selection bar, and the
// commands that set it: a circle's diameter, an arc's radius, a line's length,
// or the width and height of anything else.

import type { Command } from './commands';
import { scaleAbout, stretchAbout } from './editCommands';
import { dist, type Vec } from './geometry';
import type { BilldDocument, SketchCurve } from './model';
import { MIN_LENGTH } from './sketchCommands';
import { boundsOf, resolveCurve } from './sketchQuery';

export type SizeField = 'diameter' | 'radius' | 'length' | 'width' | 'height';

export type SelectionSize =
  | { readonly kind: 'circle'; readonly diameter: number; readonly center: Vec }
  | { readonly kind: 'arc'; readonly radius: number }
  | { readonly kind: 'line'; readonly length: number }
  | {
      readonly kind: 'box';
      readonly width: number;
      readonly height: number;
      /** Circles or arcs are in it, so width and height change together. */
      readonly even: boolean;
    };

function curvesOf(doc: BilldDocument, ids: Iterable<string>): SketchCurve[] {
  const out: SketchCurve[] = [];
  for (const id of ids) {
    const c = doc.sketch.curves[id];
    if (c) out.push(c);
  }
  return out;
}

export function selectionSize(doc: BilldDocument, ids: Iterable<string>): SelectionSize | null {
  const curves = curvesOf(doc, ids);
  if (curves.length === 0) return null;
  if (curves.length === 1) {
    const r = resolveCurve(doc.sketch, curves[0]!);
    if (r.kind === 'circle') return { kind: 'circle', diameter: 2 * r.r, center: r.center };
    if (r.kind === 'arc') return { kind: 'arc', radius: r.r };
    if (r.kind === 'line') return { kind: 'line', length: dist(r.a, r.b) };
  }
  const b = boundsOf(curves.map((c) => resolveCurve(doc.sketch, c)));
  if (!b) return null;
  return { kind: 'box', width: b.maxX - b.minX, height: b.maxY - b.minY, even: curves.some((c) => c.kind === 'circle' || c.kind === 'arc') };
}

/**
 * The command that makes the selection `mm` big in `field`. Circles and arcs
 * keep their centre; a line keeps its first end; anything else keeps the
 * centre of its box. `lock` keeps width and height in proportion. Returns an error message when it can't be done.
 */
export function resizeCommand(doc: BilldDocument, ids: readonly string[], field: SizeField, mm: number, lock = false): Command | string {
  if (!Number.isFinite(mm) || mm < MIN_LENGTH) return 'Size must be more than zero';
  const size = selectionSize(doc, ids);
  if (!size) return 'Nothing selected';
  const curves = curvesOf(doc, ids);

  if (size.kind === 'circle' && field === 'diameter') {
    return { type: 'transformCurves', ids, m: scaleAbout(size.center, mm / size.diameter) };
  }
  if (size.kind === 'arc' && field === 'radius') {
    const r = resolveCurve(doc.sketch, curves[0]!);
    if (r.kind !== 'arc') return 'Not an arc';
    return { type: 'transformCurves', ids, m: scaleAbout(r.center, mm / size.radius) };
  }
  if (size.kind === 'line' && field === 'length') {
    const c = curves[0]!;
    const r = resolveCurve(doc.sketch, c);
    if (c.kind !== 'line' || r.kind !== 'line') return 'Not a line';
    const k = mm / size.length;
    return { type: 'movePoints', moves: [{ id: c.b, x: r.a[0] + (r.b[0] - r.a[0]) * k, y: r.a[1] + (r.b[1] - r.a[1]) * k }] };
  }
  if (size.kind === 'box' && (field === 'width' || field === 'height')) {
    const b = boundsOf(curves.map((c) => resolveCurve(doc.sketch, c)))!;
    const center: Vec = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
    const now = field === 'width' ? size.width : size.height;
    if (now < MIN_LENGTH) return field === 'width' ? 'It has no width to change' : 'It has no height to change';
    const k = mm / now;
    if (size.even || lock) return { type: 'transformCurves', ids, m: scaleAbout(center, k) };
    return { type: 'transformCurves', ids, m: field === 'width' ? stretchAbout(center, k, 1) : stretchAbout(center, 1, k) };
  }
  return `No ${field} for this selection`;
}
