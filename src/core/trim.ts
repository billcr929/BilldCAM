// Trim: click a piece of a line and it goes, back to the nearest line that
// crosses or touches it on each side. A line nothing crosses goes whole.

import { dist, type Vec } from './geometry';
import { cutsOn } from './areas';
import { closestPosition, curvePart, curvePoint } from './intersect';
import { curveEnds, findLayer, type BilldDocument, type SketchCurve, type SketchPoint } from './model';
import { pruneOrphans } from './sketchCommands';
import { curvePolyline, visibleCurves, type ResolvedCurve } from './sketchQuery';

export interface TrimCurve {
  readonly type: 'trimCurve';
  readonly id: string;
  /** The clicked place, mm. The piece of the curve nearest to it is removed. */
  readonly x: number;
  readonly y: number;
}

type Result = { ok: true; doc: BilldDocument } | { ok: false; error: string };

interface Split {
  readonly curve: ResolvedCurve;
  /** The piece that goes. */
  readonly gone: readonly [number, number];
  /** The pieces that stay, in order along the curve. */
  readonly kept: readonly (readonly [number, number])[];
}

function split(doc: BilldDocument, id: string, p: Vec): Split | null {
  const shown = visibleCurves(doc);
  const curve = shown.find((c) => c.id === id);
  if (!curve || !p.every(Number.isFinite)) return null;
  const t = closestPosition(curve, p);
  const cuts = cutsOn(curve, shown).map((k) => k.t);
  if (curve.kind === 'circle') {
    if (cuts.length < 2) return { curve, gone: [0, 1], kept: [] };
    const i = cuts.findIndex((k) => k > t);
    // Before the first cut or after the last is the piece that runs through 3 o'clock.
    if (i <= 0) return { curve, gone: [cuts[cuts.length - 1]!, cuts[0]! + 1], kept: [[cuts[0]!, cuts[cuts.length - 1]!]] };
    return { curve, gone: [cuts[i - 1]!, cuts[i]!], kept: [[cuts[i]!, cuts[i - 1]! + 1]] };
  }
  const before = cuts.filter((k) => k <= t).pop();
  const after = cuts.find((k) => k > t);
  const kept: [number, number][] = [];
  if (before !== undefined) kept.push([0, before]);
  if (after !== undefined) kept.push([after, 1]);
  return { curve, gone: [before ?? 0, after ?? 1], kept };
}

/** Outline of the piece a trim would remove, for showing it under the cursor. Null when there is no such curve. */
export function trimPreview(doc: BilldDocument, id: string, p: Vec, tol: number): Vec[] | null {
  const s = split(doc, id, p);
  return s && curvePolyline(s.kept.length === 0 ? s.curve : curvePart(s.curve, ...s.gone), tol);
}

export function trimCurve(doc: BilldDocument, cmd: TrimCurve): Result {
  const old = doc.sketch.curves[cmd.id];
  const s = split(doc, cmd.id, [cmd.x, cmd.y]);
  if (!old || !s) return { ok: false, error: 'Nothing to trim' };
  const layer = findLayer(doc, old.layerId);
  if (layer?.locked) return { ok: false, error: `${layer.name} is locked` };

  let next = doc.nextId;
  const points: Record<string, SketchPoint> = { ...doc.sketch.points };
  const c = s.curve;

  // Ends of the other shown curves: a cut that lands on one joins it, so trimmed shapes close up.
  const shown = new Set(doc.layers.filter((l) => l.visible).map((l) => l.id));
  const ends = new Set<string>();
  // The original of a pattern never hangs on one of its own copies: those are made again from it.
  const repeated = doc.patterns.some((p) => p.sources.includes(old.id));
  for (const o of Object.values(doc.sketch.curves)) if (o.id !== old.id && shown.has(o.layerId)) for (const e of curveEnds(o) ?? []) if (!repeated || !e.includes('~')) ends.add(e);
  const addPoint = (p: Vec): string => {
    const id = `P${next++}`;
    points[id] = { id, x: p[0], y: p[1] };
    return id;
  };
  const cutPoint = (t: number): string => {
    const p = curvePoint(c, t);
    for (const id of ends) {
      const e = points[id]!;
      if (dist([e.x, e.y], p) <= 1e-6) return id;
    }
    return addPoint(p);
  };

  const piece = ([t0, t1]: readonly [number, number], id: string): SketchCurve => {
    const base = { id, layerId: old.layerId };
    const own = curveEnds(old);
    const a = own && t0 === 0 ? own[0] : cutPoint(t0);
    const b = own && t1 === 1 ? own[1] : cutPoint(t1);
    if (old.kind === 'line') return { ...base, kind: 'line', a, b };
    if (old.kind !== 'bezier') return { ...base, kind: 'arc', center: old.center, start: a, end: b };
    const part = curvePart(c, t0, t1);
    if (part.kind !== 'bezier') throw new Error('Not a curve');
    return { ...base, kind: 'bezier', a, c1: addPoint(part.c1), c2: addPoint(part.c2), b };
  };

  // The first piece that stays keeps the curve's id, so what refers to it still does.
  const curves: Record<string, SketchCurve> = {};
  for (const o of Object.values(doc.sketch.curves)) {
    if (o.id !== old.id) curves[o.id] = o;
    else {
      s.kept.forEach((k, i) => {
        const id = i === 0 ? old.id : `C${next++}`;
        curves[id] = piece(k, id);
      });
    }
  }
  return { ok: true, doc: { ...doc, sketch: pruneOrphans({ points, curves }), nextId: next } };
}
