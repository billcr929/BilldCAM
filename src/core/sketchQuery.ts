// Read-only questions about the sketch: where a curve is, how far a point is
// from it, what is inside a box, and where the snap points are.
// Used by both views; never changes the model.

import {
  angleOf,
  angleOnArc,
  arcPoints,
  bezierAt,
  bezierPoints,
  boxOf,
  ccwSweep,
  dist,
  distToArc,
  distToSegment,
  inBox,
  lerp,
  polar,
  segmentTouchesBox,
  TAU,
  type Box,
  type Vec,
} from './geometry';
import { finishedSketch } from './fillets';
import { curvePointIds, type BilldDocument, type Sketch, type SketchCurve, type SketchPoint } from './model';

export type ResolvedCurve =
  | { readonly id: string; readonly layerId: string; readonly kind: 'line'; readonly a: Vec; readonly b: Vec }
  | {
      readonly id: string;
      readonly layerId: string;
      readonly kind: 'arc';
      readonly center: Vec;
      readonly r: number;
      /** Start angle and counter-clockwise sweep, radians. */
      readonly a0: number;
      readonly sweep: number;
      readonly start: Vec;
      readonly end: Vec;
    }
  | { readonly id: string; readonly layerId: string; readonly kind: 'circle'; readonly center: Vec; readonly r: number }
  | { readonly id: string; readonly layerId: string; readonly kind: 'bezier'; readonly a: Vec; readonly c1: Vec; readonly c2: Vec; readonly b: Vec };

function at(sketch: Sketch, id: string): Vec {
  const p = sketch.points[id];
  if (!p) throw new Error(`No point ${id}`);
  return [p.x, p.y];
}

/** Each curve as last resolved, with the points it was resolved from. */
const resolved = new WeakMap<SketchCurve, { readonly from: readonly (SketchPoint | undefined)[]; readonly r: ResolvedCurve }>();

/**
 * Turn a curve's point ids into coordinates. A curve that hasn't changed comes
 * back as the same object, so what else is known about it can be kept too.
 */
export function resolveCurve(sketch: Sketch, c: SketchCurve): ResolvedCurve {
  const from = curvePointIds(c).map((id) => sketch.points[id]);
  const known = resolved.get(c);
  if (known && known.from.every((p, i) => p === from[i])) return known.r;
  const r = resolve(sketch, c);
  // Only a finished curve is kept: one still being put together could change.
  if (Object.isFrozen(c) && from.every((p) => Object.isFrozen(p))) resolved.set(c, { from, r });
  return r;
}

function resolve(sketch: Sketch, c: SketchCurve): ResolvedCurve {
  switch (c.kind) {
    case 'line':
      return { id: c.id, layerId: c.layerId, kind: 'line', a: at(sketch, c.a), b: at(sketch, c.b) };
    case 'arc': {
      const center = at(sketch, c.center);
      const start = at(sketch, c.start);
      const r = dist(center, start);
      const a0 = angleOf(center, start);
      const a1 = angleOf(center, at(sketch, c.end));
      // The end point sits on the circle; use the exact radius for it.
      return { id: c.id, layerId: c.layerId, kind: 'arc', center, r, a0, sweep: ccwSweep(a0, a1), start, end: polar(center, r, a1) };
    }
    case 'circle':
      return { id: c.id, layerId: c.layerId, kind: 'circle', center: at(sketch, c.center), r: c.r };
    case 'bezier':
      return { id: c.id, layerId: c.layerId, kind: 'bezier', a: at(sketch, c.a), c1: at(sketch, c.c1), c2: at(sketch, c.c2), b: at(sketch, c.b) };
  }
}

/** Curves on layers that are shown, in drawing order, with rounded corners in place. */
export function visibleCurves(doc: BilldDocument): ResolvedCurve[] {
  const shown = new Set(doc.layers.filter((l) => l.visible).map((l) => l.id));
  const { sketch } = finishedSketch(doc);
  return Object.values(sketch.curves)
    .filter((c) => shown.has(c.layerId))
    .map((c) => resolveCurve(sketch, c));
}

/** Curves that can be clicked: shown and not locked. Fillets are picked by their corner, not their arc. */
export function pickableCurves(doc: BilldDocument): ResolvedCurve[] {
  const ok = new Set(doc.layers.filter((l) => l.visible && !l.locked).map((l) => l.id));
  return visibleCurves(doc).filter((c) => ok.has(c.layerId) && doc.sketch.curves[c.id]);
}

/** The two accuracies asked for over and over: outlines of areas (regions.ts, areas.ts), and how far the cursor is. */
const KEPT_TOLS = [0.005, 0.001];
const polylines = KEPT_TOLS.map(() => new WeakMap<ResolvedCurve, readonly Vec[]>());

/** The curve as a chain of points, within `tol` mm of the true shape. */
export function curvePolyline(c: ResolvedCurve, tol: number): readonly Vec[] {
  const kept = polylines[KEPT_TOLS.indexOf(tol)];
  const known = kept?.get(c);
  if (known) return known;
  const pts = polyline(c, tol);
  kept?.set(c, pts);
  return pts;
}

function polyline(c: ResolvedCurve, tol: number): Vec[] {
  switch (c.kind) {
    case 'line':
      return [c.a, c.b];
    case 'arc':
      return arcPoints(c.center, c.r, c.a0, c.sweep, tol);
    case 'circle':
      return arcPoints(c.center, c.r, 0, TAU, tol);
    case 'bezier':
      return bezierPoints(c.a, c.c1, c.c2, c.b, tol);
  }
}

export function distToCurve(c: ResolvedCurve, p: Vec): number {
  switch (c.kind) {
    case 'line':
      return distToSegment(p, c.a, c.b);
    case 'arc':
      return distToArc(p, c.center, c.r, c.a0, c.a0 + c.sweep);
    case 'circle':
      return Math.abs(dist(p, c.center) - c.r);
    case 'bezier': {
      const pts = curvePolyline(c, 0.001);
      let best = Infinity;
      for (let i = 1; i < pts.length; i++) best = Math.min(best, distToSegment(p, pts[i - 1]!, pts[i]!));
      return best;
    }
  }
}

/** Nearest curve within `tol` mm of p, or null. */
export function curveAt(curves: readonly ResolvedCurve[], p: Vec, tol: number): ResolvedCurve | null {
  let best: ResolvedCurve | null = null;
  let bestD = tol;
  for (const c of curves) {
    // A Bézier never leaves the box around its four points; most can be ruled out by it.
    if (c.kind === 'bezier') {
      if (Math.min(c.a[0], c.c1[0], c.c2[0], c.b[0]) > p[0] + tol || Math.max(c.a[0], c.c1[0], c.c2[0], c.b[0]) < p[0] - tol) continue;
      if (Math.min(c.a[1], c.c1[1], c.c2[1], c.b[1]) > p[1] + tol || Math.max(c.a[1], c.c1[1], c.c2[1], c.b[1]) < p[1] - tol) continue;
    }
    const d = distToCurve(c, p);
    if (d <= bestD) {
      best = c;
      bestD = d;
    }
  }
  return best;
}

/**
 * Box selection. `window`: the whole curve must be inside (drag left to right).
 * Otherwise any curve the box touches is picked (drag right to left).
 */
export function curvesInBox(curves: readonly ResolvedCurve[], a: Vec, b: Vec, window: boolean, tol: number): string[] {
  const box: Box = boxOf(a, b);
  return curves
    .filter((c) => {
      const pts = curvePolyline(c, tol);
      if (window) return pts.every((p) => inBox(p, box));
      for (let i = 1; i < pts.length; i++) if (segmentTouchesBox(pts[i - 1]!, pts[i]!, box)) return true;
      return false;
    })
    .map((c) => c.id);
}

export type SnapKind = 'end' | 'mid' | 'center' | 'quad' | 'grid' | 'handle' | 'origin';

export interface SnapTarget {
  readonly kind: SnapKind;
  readonly p: Vec;
  /** Set when the target is a sketch point, so a new curve joins it. */
  readonly pointId?: string;
}

/** Every point a cursor can snap to on the shown layers. */
export function snapTargets(doc: BilldDocument): SnapTarget[] {
  // The origin (X0 Y0) is always a snap point.
  const out: SnapTarget[] = [{ kind: 'origin', p: [0, 0] }];
  const seen = new Set<string>();
  const point = (kind: SnapKind, id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const p = doc.sketch.points[id];
    if (p) out.push({ kind, p: [p.x, p.y], pointId: id });
  };
  const shown = new Set(doc.layers.filter((l) => l.visible).map((l) => l.id));
  for (const c of Object.values(doc.sketch.curves)) {
    if (!shown.has(c.layerId)) continue;
    const r = resolveCurve(doc.sketch, c);
    if (c.kind === 'line' && r.kind === 'line') {
      point('end', c.a);
      point('end', c.b);
      out.push({ kind: 'mid', p: lerp(r.a, r.b, 0.5) });
    } else if (c.kind === 'arc' && r.kind === 'arc') {
      point('end', c.start);
      point('end', c.end);
      point('center', c.center);
      out.push({ kind: 'mid', p: polar(r.center, r.r, r.a0 + r.sweep / 2) });
    } else if (c.kind === 'bezier' && r.kind === 'bezier') {
      point('end', c.a);
      point('end', c.b);
      out.push({ kind: 'mid', p: bezierAt(r.a, r.c1, r.c2, r.b, 0.5) });
    } else if (c.kind === 'circle' && r.kind === 'circle') {
      point('center', c.center);
      for (let i = 0; i < 4; i++) out.push({ kind: 'quad', p: polar(r.center, r.r, (i * Math.PI) / 2) });
    }
  }
  return out;
}

/**
 * Where the cursor lands: the nearest snap target within `tol` mm, else the
 * nearest grid point if `grid` (mm) is given, else the cursor itself.
 * Sketch points win over midpoints and quadrants at the same distance.
 */
export function snap(targets: readonly SnapTarget[], p: Vec, tol: number, grid: number | null): SnapTarget {
  let best: SnapTarget | null = null;
  let bestD = Infinity;
  for (const t of targets) {
    const d = dist(t.p, p) - (t.pointId ? tol * 0.25 : 0);
    if (dist(t.p, p) <= tol && d < bestD) {
      best = t;
      bestD = d;
    }
  }
  if (best) return best;
  if (grid && grid > 0) return { kind: 'grid', p: [Math.round(p[0] / grid) * grid, Math.round(p[1] / grid) * grid] };
  return { kind: 'grid', p };
}

/** The sketch point exactly at p (within 1e-9 mm), if any. */
export function pointAt(sketch: Sketch, p: Vec): string | undefined {
  for (const pt of Object.values(sketch.points)) if (Math.abs(pt.x - p[0]) < 1e-9 && Math.abs(pt.y - p[1]) < 1e-9) return pt.id;
  return undefined;
}

/** Exact bounding box of all shown curves, or null when nothing is drawn. */
export function sketchBounds(doc: BilldDocument): Box | null {
  return boundsOf(visibleCurves(doc));
}

/** Exact bounding box of some curves, or null for none. */
export function boundsOf(curves: readonly ResolvedCurve[]): Box | null {
  let box: Box | null = null;
  const grow = (p: Vec) => {
    box = box
      ? { minX: Math.min(box.minX, p[0]), minY: Math.min(box.minY, p[1]), maxX: Math.max(box.maxX, p[0]), maxY: Math.max(box.maxY, p[1]) }
      : { minX: p[0], minY: p[1], maxX: p[0], maxY: p[1] };
  };
  for (const c of curves) {
    if (c.kind === 'line') {
      grow(c.a);
      grow(c.b);
    } else if (c.kind === 'bezier') {
      for (const p of bezierPoints(c.a, c.c1, c.c2, c.b, 0.0005)) grow(p);
    } else {
      const full = c.kind === 'circle';
      if (!full) {
        grow(c.start);
        grow(c.end);
      }
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2;
        if (full || angleOnArc(a, c.a0, c.a0 + c.sweep)) grow(polar(c.center, c.r, a));
      }
    }
  }
  return box;
}

/** Sketch points a cursor can grab to drag: ends and centres of pickable curves. */
export function grabPoints(doc: BilldDocument, selected?: ReadonlySet<string>): SnapTarget[] {
  const ok = new Set(doc.layers.filter((l) => l.visible && !l.locked).map((l) => l.id));
  const out: SnapTarget[] = [];
  const seen = new Set<string>();
  for (const c of Object.values(doc.sketch.curves)) {
    if (!ok.has(c.layerId)) continue;
    const grabs: [string, SnapKind][] =
      c.kind === 'line'
        ? [[c.a, 'end'], [c.b, 'end']]
        : c.kind === 'arc'
          ? [[c.start, 'end'], [c.end, 'end'], [c.center, 'center']]
          : c.kind === 'bezier'
            ? [[c.a, 'end'], [c.b, 'end'], ...(selected?.has(c.id) ? ([[c.c1, 'handle'], [c.c2, 'handle']] as [string, SnapKind][]) : [])]
            : [[c.center, 'center']];
    for (const [id, kind] of grabs) {
      if (seen.has(id)) continue;
      seen.add(id);
      const p = doc.sketch.points[id]!;
      out.push({ kind, p: [p.x, p.y], pointId: id });
    }
  }
  return out;
}
