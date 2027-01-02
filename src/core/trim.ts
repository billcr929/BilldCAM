// Trim: click a piece of a line and it goes, back to the nearest line that
// crosses or touches it on each side. A line nothing crosses goes whole.
//
// What stays is exactly what was on screen. So a rounded corner that loses one
// of its sides turns into plain lines and arcs, and a dimension that measured
// the piece that went is dropped rather than pulling the line back out.

import { dist, type Vec } from './geometry';
import { cutsOn } from './areas';
import { isDriving, orderRefs, placementOf, ruleFor } from './constraints';
import { finishedSketch } from './fillets';
import { closestPosition, curvePart, curvePoint } from './intersect';
import { curveEnds, curvePointIds, findLayer, type BilldDocument, type Constraint, type SketchCurve, type SketchPoint } from './model';
import { pruneOrphans } from './sketchCommands';
import { holds } from './solver';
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
export function trimPreview(doc: BilldDocument, id: string, p: Vec, tol: number): readonly Vec[] | null {
  const s = split(doc, id, p);
  return s && curvePolyline(s.kept.length === 0 ? s.curve : curvePart(s.curve, ...s.gone), tol);
}

/** Curves a trim can take a piece of: all that is drawn, finished corners too, on layers that aren't locked. */
export function trimmableCurves(doc: BilldDocument): ResolvedCurve[] {
  return visibleCurves(doc).filter((c) => !findLayer(doc, c.layerId)?.locked);
}

/** Corners that stop being corners when this piece goes. */
function cornersHit(doc: BilldDocument, s: Split): Set<string> {
  const { corners } = finishedSketch(doc);
  const own = corners.get(s.curve.id);
  const hit = new Set<string>(own ? [own.pointId] : []);
  const drawn = doc.sketch.curves[s.curve.id];
  const ends = drawn ? curveEnds(drawn) : null;
  if (ends && s.gone[0] === 0) hit.add(ends[0]);
  if (ends && s.gone[1] === 1) hit.add(ends[1]);
  return withPartners(doc, hit);
}

/** Two corners that use up the line between them go together. */
function withPartners(doc: BilldDocument, hit: Set<string>): Set<string> {
  const { corners, usedUp } = finishedSketch(doc);
  for (let size = -1; size !== hit.size; ) {
    size = hit.size;
    for (const { pointId, joins } of corners.values()) {
      if (hit.has(pointId)) for (const j of joins) if (usedUp.has(j)) for (const e of curveEnds(doc.sketch.curves[j]!)!) hit.add(e);
    }
  }
  return hit;
}

/** Turn finished corners into plain curves that look the same. `name` gives the new id of a corner's curve. */
export function plainCorners(doc: BilldDocument, at: ReadonlySet<string>): { doc: BilldDocument; name: ReadonlyMap<string, string> } {
  const { sketch, corners, usedUp } = finishedSketch(doc);
  const fillets = doc.fillets.map((f) => ({ ...f, points: f.points.filter((p) => !at.has(p)) })).filter((f) => f.points.length > 0);
  const mine = [...corners].filter(([, c]) => at.has(c.pointId));
  let next = doc.nextId;
  const name = new Map<string, string>();
  const newPoint = new Map<string, string>();
  const points: Record<string, SketchPoint> = { ...doc.sketch.points };
  const curves: Record<string, SketchCurve> = { ...doc.sketch.curves };
  const pt = (id: string): string => {
    if (doc.sketch.points[id]) return id;
    const known = newPoint.get(id);
    if (known) return known;
    const fresh = `P${next++}`;
    newPoint.set(id, fresh);
    points[fresh] = { ...sketch.points[id]!, id: fresh };
    return fresh;
  };
  for (const [id, { pointId, joins }] of mine) {
    const c = sketch.curves[id]!;
    const fresh = `C${next++}`;
    name.set(id, fresh);
    curves[fresh] = c.kind === 'arc' ? { ...c, id: fresh, center: pt(c.center), start: pt(c.start), end: pt(c.end) } : { ...(c as Extract<SketchCurve, { kind: 'line' }>), id: fresh, a: pt((c as { a: string }).a), b: pt((c as { b: string }).b) };
    for (const j of joins) {
      if (usedUp.has(j)) delete curves[j];
      const [side, done] = [curves[j], sketch.curves[j]];
      if (side?.kind === 'line' && done?.kind === 'line') curves[j] = { ...side, a: side.a === pointId ? pt(done.a) : side.a, b: side.b === pointId ? pt(done.b) : side.b };
      if (side?.kind === 'arc' && done?.kind === 'arc') curves[j] = { ...side, start: side.start === pointId ? pt(done.start) : side.start, end: side.end === pointId ? pt(done.end) : side.end };
    }
  }
  return { doc: { ...doc, fillets, nextId: next, sketch: pruneOrphans({ points, curves }) }, name };
}

/** Drop the constraints that what is left doesn't meet, so nothing that stays moves. */
export function dropBroken(doc: BilldDocument): BilldDocument {
  const at = placementOf(doc.sketch);
  const met = (c: Constraint) => !!orderRefs(doc.sketch, c.kind, c.refs) && (!isDriving(c) || holds([], [ruleFor(doc.sketch, c, at, at, [c])], at));
  const all = Object.values(doc.constraints);
  const left = all.filter(met);
  return left.length === all.length ? doc : { ...doc, constraints: Object.fromEntries(left.map((c) => [c.id, c])) };
}

/**
 * The rules on parts that were picked up and put down somewhere else: what
 * ties them to anything they left, or to the axes, goes, and so does a Fix.
 * `quarter`: curves and points turned a quarter turn, whose level lines are
 * upright now.
 */
export function rulesAfterMove(doc: BilldDocument, moved: ReadonlySet<string>, quarter: ReadonlySet<string> = new Set()): BilldDocument {
  if (Object.keys(doc.constraints).length === 0) return doc;
  const left = Object.values(doc.constraints).filter((c) => c.kind !== 'fix' || !c.refs.some((r) => moved.has(r)));
  const turned = left.map((c): Constraint => {
    const kind = TURNED[c.kind];
    return kind && c.refs.every((r) => quarter.has(r)) ? ({ ...c, kind } as Constraint) : c;
  });
  return dropBroken({ ...doc, constraints: Object.fromEntries(turned.map((c) => [c.id, c])) });
}

const TURNED: Partial<Record<Constraint['kind'], Constraint['kind']>> = { horizontal: 'vertical', vertical: 'horizontal', distanceX: 'distanceY', distanceY: 'distanceX' };

export function trimCurve(before: BilldDocument, cmd: TrimCurve): Result {
  const s = split(before, cmd.id, [cmd.x, cmd.y]);
  if (!s) return { ok: false, error: 'Nothing to trim' };
  const corners = cornersHit(before, s);
  for (;;) {
    const r = cut(before, s, corners);
    // A corner can depend on how long its sides are. One that would now come out differently turns plain too.
    const changed = r.ok ? changedCorners(before, r.doc).filter((p) => !corners.has(p)) : [];
    if (changed.length === 0) return r;
    for (const p of changed) corners.add(p);
    withPartners(before, corners);
  }
}

/** Corners still finished by a fillet that no longer look the way they did. */
function changedCorners(before: BilldDocument, after: BilldDocument): string[] {
  const [was, now] = [finishedSketch(before), finishedSketch(after)];
  const still = new Set(after.fillets.flatMap((f) => f.points));
  const same = (id: string) => {
    const [a, b] = [was.sketch.curves[id]!, now.sketch.curves[id]];
    if (!b || a.kind !== b.kind) return false;
    const [pa, pb] = [curvePointIds(a), curvePointIds(b)];
    const at = (f: typeof was, p: string): Vec => [f.sketch.points[p]!.x, f.sketch.points[p]!.y];
    return pa.every((p, i) => dist(at(was, p), at(now, pb[i]!)) <= 1e-6);
  };
  return [...new Set([...was.corners].filter(([id, c]) => still.has(c.pointId) && !same(id)).map(([, c]) => c.pointId))];
}

/** Remove the piece, with these corners turned plain. */
function cut(before: BilldDocument, s: Split, corners: ReadonlySet<string>): Result {
  const { doc, name } = plainCorners(before, corners);
  const old = doc.sketch.curves[name.get(s.curve.id) ?? s.curve.id]!;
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
  // The point of a rounded corner isn't on screen, so nothing lands on it.
  for (const f of doc.fillets) for (const p of f.points) ends.delete(p);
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
  return { ok: true, doc: dropBroken({ ...doc, sketch: pruneOrphans({ points, curves }), nextId: next }) };
}
