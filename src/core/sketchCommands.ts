// Commands that add and remove sketch geometry. Called from applyCommand.

import { dist, type Vec } from './geometry';
import { curveEnds, curvePointIds, findLayer, type BilldDocument, type Sketch, type SketchCurve, type SketchPoint } from './model';

/** A point for a new curve: either a new location (mm) or an existing sketch point to join to. */
export type PointInput = { readonly x: number; readonly y: number } | { readonly id: string };

/** A new curve. Point fields are indexes into the command's `points` list. */
export type CurveInput =
  | { readonly kind: 'line'; readonly a: number; readonly b: number }
  | { readonly kind: 'arc'; readonly center: number; readonly start: number; readonly end: number }
  | { readonly kind: 'circle'; readonly center: number; readonly r: number }
  | { readonly kind: 'bezier'; readonly a: number; readonly c1: number; readonly c2: number; readonly b: number };

export interface AddCurves {
  readonly type: 'addCurves';
  readonly points: readonly PointInput[];
  readonly curves: readonly CurveInput[];
  /**
   * Sizes that were typed while drawing, kept as dimensions. The shape also
   * keeps its level, upright and square lines, as does one joined to a shape
   * that has dimensions already (then also with an empty list). Left out:
   * the curves stay free.
   */
  readonly sizes?: readonly DrawnSize[];
}

/** A typed size: a line's length or its angle from the X axis, a circle's diameter, or an arc's radius. */
export interface DrawnSize {
  readonly kind: 'distance' | 'angle' | 'diameter' | 'radius';
  /** Index into the command's `curves`. */
  readonly curve: number;
  /** mm, or degrees. */
  readonly value: number;
  readonly expr?: string;
  /** Where the number goes on the drawing, mm. */
  readonly at: Vec;
}

export interface DeleteCurves {
  readonly type: 'deleteCurves';
  readonly ids: readonly string[];
}

/** Smallest length the sketch accepts: 0.0001 mm. */
export const MIN_LENGTH = 1e-4;

type Result = { ok: true; doc: BilldDocument } | { ok: false; error: string };

export function pointVec(sketch: Sketch, id: string): Vec {
  const p = sketch.points[id];
  if (!p) throw new Error(`No point ${id}`);
  return [p.x, p.y];
}

/**
 * Finds the point (within 1e-9 mm) a new one should join. Curve handles are
 * never joined: a handle resting on an end must still pull away on its own.
 */
function joiner(sketch: Sketch) {
  const cell = (v: number) => Math.floor(v * 1e4);
  const cells = new Map<string, SketchPoint[]>();
  const add = (p: SketchPoint) => {
    const k = `${cell(p.x)},${cell(p.y)}`;
    const list = cells.get(k);
    if (list) list.push(p);
    else cells.set(k, [p]);
  };
  const handles = new Set<string>();
  for (const c of Object.values(sketch.curves)) if (c.kind === 'bezier') handles.add(c.c1).add(c.c2);
  for (const c of Object.values(sketch.curves)) for (const id of curveEnds(c) ?? []) handles.delete(id);
  for (const p of Object.values(sketch.points)) if (!handles.has(p.id)) add(p);
  const find = (x: number, y: number): SketchPoint | undefined => {
    for (const cx of new Set([cell(x - 1e-9), cell(x + 1e-9)]))
      for (const cy of new Set([cell(y - 1e-9), cell(y + 1e-9)])) {
        const hit = cells.get(`${cx},${cy}`)?.find((q) => Math.abs(q.x - x) < 1e-9 && Math.abs(q.y - y) < 1e-9);
        if (hit) return hit;
      }
    return undefined;
  };
  return { add, find };
}

/** `apart`: join the new curves to each other but not to what is already drawn (imports). */
export function addCurves(doc: BilldDocument, cmd: AddCurves, apart = false): Result {
  const layer = findLayer(doc, doc.activeLayerId);
  if (!layer) return { ok: false, error: 'No active layer' };
  if (layer.locked) return { ok: false, error: `${layer.name} is locked` };
  if (cmd.curves.length === 0) return { ok: false, error: 'Nothing to add' };

  let next = doc.nextId;
  const points: Record<string, SketchPoint> = { ...doc.sketch.points };
  const ids: string[] = [];
  let index: ReturnType<typeof joiner> | null = null;
  const join = () => (index ??= joiner(apart ? { points: {}, curves: {} } : doc.sketch));
  const handleOnly = new Set<number>();
  for (const c of cmd.curves) if (c.kind === 'bezier') handleOnly.add(c.c1).add(c.c2);
  for (const c of cmd.curves) {
    if (c.kind === 'line' || c.kind === 'bezier') for (const i of [c.a, c.b]) handleOnly.delete(i);
    else if (c.kind === 'arc') for (const i of [c.center, c.start, c.end]) handleOnly.delete(i);
    else if (c.kind === 'circle') handleOnly.delete(c.center);
  }
  for (const [i, p] of cmd.points.entries()) {
    if ('id' in p) {
      if (!points[p.id]) return { ok: false, error: `No point ${p.id}` };
      ids.push(p.id);
    } else {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return { ok: false, error: 'Point is not a number' };
      // A new point exactly on an existing one joins it, so chains stay connected.
      const same = handleOnly.has(i) ? undefined : join().find(p.x, p.y);
      if (same) {
        ids.push(same.id);
        continue;
      }
      const id = `P${next++}`;
      points[id] = { id, x: p.x, y: p.y };
      if (!handleOnly.has(i)) join().add(points[id]);
      ids.push(id);
    }
  }

  const pt = (i: number): string | undefined => (Number.isInteger(i) ? ids[i] : undefined);
  const at = (id: string): Vec => [points[id]!.x, points[id]!.y];
  const curves: Record<string, SketchCurve> = { ...doc.sketch.curves };
  for (const c of cmd.curves) {
    const id = `C${next++}`;
    const layerId = layer.id;
    if (c.kind === 'line') {
      const a = pt(c.a);
      const b = pt(c.b);
      if (!a || !b) return { ok: false, error: 'Line point missing' };
      if (dist(at(a), at(b)) < MIN_LENGTH) return { ok: false, error: 'Line has no length' };
      curves[id] = { id, layerId, kind: 'line', a, b };
    } else if (c.kind === 'arc') {
      const center = pt(c.center);
      const start = pt(c.start);
      const end = pt(c.end);
      if (!center || !start || !end) return { ok: false, error: 'Arc point missing' };
      const r = dist(at(center), at(start));
      if (r < MIN_LENGTH) return { ok: false, error: 'Arc has no radius' };
      if (Math.abs(dist(at(center), at(end)) - r) > 1e-6 * Math.max(1, r)) {
        return { ok: false, error: 'Arc ends are not the same distance from the centre' };
      }
      if (start === end || dist(at(start), at(end)) < MIN_LENGTH) return { ok: false, error: 'Arc has no length' };
      curves[id] = { id, layerId, kind: 'arc', center, start, end };
    } else if (c.kind === 'circle') {
      const center = pt(c.center);
      if (!center) return { ok: false, error: 'Circle centre missing' };
      if (!Number.isFinite(c.r) || c.r < MIN_LENGTH) return { ok: false, error: 'Circle has no radius' };
      curves[id] = { id, layerId, kind: 'circle', center, r: c.r };
    } else if (c.kind === 'bezier') {
      const [a, c1, c2, b] = [pt(c.a), pt(c.c1), pt(c.c2), pt(c.b)];
      if (!a || !c1 || !c2 || !b) return { ok: false, error: 'Curve point missing' };
      if (a === b && c1 === c2) return { ok: false, error: 'Curve has no length' };
      const span = Math.max(dist(at(a), at(b)), dist(at(a), at(c1)), dist(at(b), at(c2)));
      if (span < MIN_LENGTH) return { ok: false, error: 'Curve has no length' };
      curves[id] = { id, layerId, kind: 'bezier', a, c1, c2, b };
    } else {
      return { ok: false, error: `Unknown curve ${(c as { kind?: unknown }).kind}` };
    }
  }

  return { ok: true, doc: { ...doc, sketch: pruneOrphans({ points, curves }), nextId: next } };
}

export function deleteCurves(doc: BilldDocument, cmd: DeleteCurves): Result {
  const gone = new Set(cmd.ids);
  const curves: Record<string, SketchCurve> = {};
  let removed = 0;
  for (const c of Object.values(doc.sketch.curves)) {
    if (gone.has(c.id)) {
      const layer = findLayer(doc, c.layerId);
      if (layer?.locked) return { ok: false, error: `${layer.name} is locked` };
      removed++;
    } else curves[c.id] = c;
  }
  if (removed === 0) return { ok: false, error: 'Nothing to delete' };
  return { ok: true, doc: { ...doc, sketch: pruneOrphans({ points: doc.sketch.points, curves }) } };
}

/** Remove every curve on a layer (used when the layer is deleted). */
export function withoutLayerCurves(sketch: Sketch, layerId: string): Sketch {
  const curves: Record<string, SketchCurve> = {};
  for (const c of Object.values(sketch.curves)) if (c.layerId !== layerId) curves[c.id] = c;
  return pruneOrphans({ points: sketch.points, curves });
}

/** Drop points that no curve uses any more. */
export function pruneOrphans(sketch: Sketch): Sketch {
  const used = new Set<string>();
  for (const c of Object.values(sketch.curves)) for (const id of curvePointIds(c)) used.add(id);
  const points: Record<string, SketchPoint> = {};
  for (const p of Object.values(sketch.points)) if (used.has(p.id)) points[p.id] = p;
  return { points, curves: sketch.curves };
}
