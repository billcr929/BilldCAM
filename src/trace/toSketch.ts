// Traced shapes (pixels, Y down) as sketch geometry (mm, Y up).

import type { CurveInput, PointInput } from '../core/sketchCommands';
import type { Piece, Pt } from './fit';
import type { TracedShape } from './trace';

export interface Placement {
  /** Where the picture's bottom left corner goes, mm. */
  readonly x: number;
  readonly y: number;
  /** mm per pixel. */
  readonly scale: number;
  /** Height of the picture in pixels. */
  readonly height: number;
}

/** Pieces shorter than this (mm) are left out and their ends joined. */
const CRUMB = 5e-4;

export function shapesToSketch(shapes: readonly TracedShape[], at: Placement): { points: PointInput[]; curves: CurveInput[] } {
  const points: { x: number; y: number }[] = [];
  const curves: CurveInput[] = [];
  const add = (p: Pt) => points.push({ x: at.x + p[0] * at.scale, y: at.y + (at.height - p[1]) * at.scale }) - 1;
  const far = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]) * at.scale;
  for (const s of shapes) {
    const pieces: Exclude<Piece, { kind: 'circle' }>[] = [];
    for (const p of s.pieces) {
      if (p.kind === 'circle') {
        if (p.r * at.scale > CRUMB) curves.push({ kind: 'circle', center: add(p.center), r: p.r * at.scale });
      } else if (far(p.a, p.b) > CRUMB || (p.kind === 'bezier' && Math.max(far(p.a, p.c1), far(p.b, p.c2)) > CRUMB)) pieces.push(p);
    }
    if (pieces.length === 0) continue;
    const first = add(pieces[0]!.a);
    let here = first;
    pieces.forEach((p, i) => {
      const end = s.closed && i === pieces.length - 1 ? first : add(p.b);
      if (p.kind === 'line') {
        if (here !== end) curves.push({ kind: 'line', a: here, b: end });
      } else if (p.kind === 'bezier') curves.push({ kind: 'bezier', a: here, c1: add(p.c1), c2: add(p.c2), b: end });
      else {
        // Turning Y over turns the arc over too; the sketch always runs them counter-clockwise.
        const [start, stop] = p.turn === 1 ? [end, here] : [here, end];
        curves.push({ kind: 'arc', center: add(centreFor(points[start]!, points[stop]!, p, at)), start, end: stop });
      }
      here = end;
    });
  }
  return { points, curves };
}

/** The arc's centre, in pixels, exactly as far from both ends as they were placed. */
function centreFor(a: { x: number; y: number }, b: { x: number; y: number }, p: Extract<Piece, { kind: 'arc' }>, at: Placement): Pt {
  const px = (q: { x: number; y: number }): Pt => [(q.x - at.x) / at.scale, at.height - (q.y - at.y) / at.scale];
  const [s, e] = [px(a), px(b)];
  const mid: Pt = [(s[0] + e[0]) / 2, (s[1] + e[1]) / 2];
  const long = Math.hypot(e[0] - s[0], e[1] - s[1]);
  const side: Pt = [-(e[1] - s[1]) / long, (e[0] - s[0]) / long];
  const k = (p.center[0] - mid[0]) * side[0] + (p.center[1] - mid[1]) * side[1];
  return [mid[0] + side[0] * k, mid[1] + side[1] * k];
}
