// Keeps the sketch true to its dimensions and constraints. applyCommand calls
// settle() after every command, so drawing, dragging, scaling, importing and
// anything added later all respect them without knowing about them.
//
// Only geometry that is tied to a constraint is ever solved. A sketch without
// constraints goes through untouched.

import { isDriving, orderRefs, placementOf, refPoints, ruleFor, type Placement, type Rule } from './constraints';
import { dist, dot, sub, type Vec } from './geometry';
import { freedom } from './freedom';
import { curvePointIds, findLayer, type BilldDocument, type Constraint, type Fillet, type Sketch, type SketchCurve } from './model';
import { patternOf } from './patterns';
import { sideCurves } from './sides';
import { holds, solve, solverReady } from './solver';

export type SettleResult = { ok: true; doc: BilldDocument } | { ok: false; error: string };

export const CONFLICT = 'Conflicts with other dimensions or constraints';
export const HELD = 'Held by its dimensions and constraints';

/** Curves and points joined to each other, directly or through constraints, and the constraints on them. */
export interface Group {
  readonly curves: readonly SketchCurve[];
  readonly pointIds: readonly string[];
  readonly constraints: readonly Constraint[];
}

/** The groups that have a driving constraint on them. */
export function constrainedGroups(doc: BilldDocument): Group[] {
  const driving = Object.values(doc.constraints).filter(isDriving);
  if (driving.length === 0) return [];
  const parent = new Map<string, string>();
  const root = (id: string): string => {
    let r = id;
    while (parent.has(r)) r = parent.get(r)!;
    if (r !== id) parent.set(id, r);
    return r;
  };
  const join = (ids: readonly string[]) => {
    for (const id of ids.slice(1)) {
      const [a, b] = [root(ids[0]!), root(id)];
      if (a !== b) parent.set(b, a);
    }
  };
  const curves = Object.values(doc.sketch.curves);
  for (const c of curves) join(curvePointIds(c));
  const pointsOf = (c: Constraint) => c.refs.flatMap((id) => refPoints(doc.sketch, id));
  for (const c of driving) join(pointsOf(c));

  const groups = new Map<string, { curves: SketchCurve[]; pointIds: string[]; constraints: Constraint[] }>();
  for (const c of driving) {
    const r = root(pointsOf(c)[0]!);
    if (!groups.has(r)) groups.set(r, { curves: [], pointIds: [], constraints: [] });
    groups.get(r)!.constraints.push(c);
  }
  for (const c of curves) groups.get(root(curvePointIds(c)[0]!))?.curves.push(c);
  for (const id of Object.keys(doc.sketch.points)) groups.get(root(id))?.pointIds.push(id);
  return [...groups.values()];
}

/** Points that can't move: on a locked layer, or held by a Fix. */
export function fixedPoints(doc: BilldDocument, group: Group): Set<string> {
  const out = lockedPoints(doc, group);
  for (const c of group.constraints) if (c.kind === 'fix') for (const id of refPoints(doc.sketch, c.refs[0]!)) out.add(id);
  return out;
}

export function lockedPoints(doc: BilldDocument, group: Group): Set<string> {
  // What is drawn from a pattern's copy can't pull the copy along.
  const out = new Set(doc.patterns.length ? group.pointIds.filter((id) => patternOf(doc, id)) : []);
  const shown = sideCurves(doc);
  for (const c of group.curves) if (shown.has(c.id) || findLayer(doc, c.layerId)?.locked) for (const id of curvePointIds(c)) out.add(id);
  return out;
}

function pick(all: Placement, group: Group): Placement {
  const points: Record<string, Vec> = {};
  const radii: Record<string, number> = {};
  for (const id of group.pointIds) points[id] = all.points[id]!;
  for (const c of group.curves) if (c.kind === 'circle') radii[c.id] = all.radii[c.id]!;
  return { points, radii };
}

/** Every constraint of a group as equations, keeping the arrangement the sketch has at `at`. */
export function rulesOf(sketch: Sketch, group: Group, at: Placement, fixed: Placement): Rule[] {
  return group.constraints.map((c) => ruleFor(sketch, c, at, fixed, group.constraints));
}

export interface SettleOptions {
  /** Points to leave where they are if possible: the side of a dimension that shouldn't move. */
  readonly hold?: readonly string[];
  /** Points being dragged. An arc's centre that moved to follow its end doesn't count as wanted there. */
  readonly dragged?: readonly string[];
}

/** Bring `after` in line with its constraints. `before` is the document the command started from. */
export function settle(before: BilldDocument, after: BilldDocument, opts: SettleOptions = {}): SettleResult {
  if (after.sketch === before.sketch && after.constraints === before.constraints && after.fillets === before.fillets) return { ok: true, doc: after };
  const doc = dropLost(after);
  const groups = constrainedGroups(doc);
  if (groups.length === 0) return { ok: true, doc };

  const old = placementOf(before.sketch);
  const now = placementOf(doc.sketch);
  const points: Record<string, Vec> = {};
  const radii: Record<string, number> = {};
  for (const group of groups) {
    const fixed = fixedPoints(doc, group);
    const edited = pick(now, group);
    // Fixed things stay where they were, whatever the command did to them.
    const kept: Placement = {
      points: Object.fromEntries(Object.entries(edited.points).map(([id, p]) => [id, fixed.has(id) ? (old.points[id] ?? p) : p])),
      radii: edited.radii,
    };
    const pins: Placement = { points: { ...edited.points, ...old.points }, radii: { ...edited.radii, ...old.radii } };
    if (holds(group.curves, rulesOf(doc.sketch, group, kept, pins), kept)) {
      Object.assign(points, kept.points);
      continue;
    }
    if (!solverReady()) return { ok: false, error: 'The constraint solver did not load' };

    const wish = new Map<string, Vec>();
    const following = new Set(opts.dragged ? group.curves.flatMap((c) => (c.kind === 'arc' && !opts.dragged!.includes(c.center) ? [c.center] : [])) : []);
    for (const [id, p] of Object.entries(edited.points)) {
      const was = old.points[id];
      if (was && !fixed.has(id) && !following.has(id) && dist(was, p) > 0) wish.set(id, p);
    }
    for (const id of opts.hold ?? []) if (edited.points[id] && !fixed.has(id)) wish.set(id, edited.points[id]!);

    // Start from the shape before the edit, so a far drag doesn't turn it over; if that leads nowhere, from the edited one.
    const starts = [kept];
    if (group.pointIds.every((id) => old.points[id])) {
      starts.unshift({ points: pick(old, group).points, radii: Object.fromEntries(Object.entries(kept.radii).map(([id, r]) => [id, old.radii[id] ?? r])) });
    }
    let found: Placement | null = null;
    for (const start of starts) {
      found = solve({ curves: group.curves, start, fixed, rules: rulesOf(doc.sketch, group, start, pins), wish });
      if (found) break;
    }
    if (!found) return { ok: false, error: doc.constraints === before.constraints ? HELD : CONFLICT };
    Object.assign(points, found.points);
    Object.assign(radii, found.radii);
  }

  const settled = place(doc, points, radii);
  if (moved(before.sketch, after.sketch) && !moved(before.sketch, settled.sketch) && settled.constraints === before.constraints && sameParts(before.sketch, settled.sketch)) {
    return { ok: false, error: HELD };
  }
  return { ok: true, doc: settled };
}

/** Forget constraints and fillet corners whose geometry is gone. */
function dropLost(doc: BilldDocument): BilldDocument {
  const all = Object.values(doc.constraints);
  const left = all.filter((c) => orderRefs(doc.sketch, c.kind, c.refs));
  const constraints = left.length === all.length ? doc.constraints : Object.fromEntries(left.map((c) => [c.id, c]));
  const onCurves = new Set(Object.values(doc.sketch.curves).flatMap(curvePointIds));
  let fillets: readonly Fillet[] = doc.fillets;
  if (fillets.some((f) => f.points.some((p) => !onCurves.has(p)))) {
    fillets = fillets.map((f) => ({ ...f, points: f.points.filter((p) => onCurves.has(p)) })).filter((f) => f.points.length > 0);
  }
  return constraints === doc.constraints && fillets === doc.fillets ? doc : { ...doc, constraints, fillets };
}

function place(doc: BilldDocument, at: Readonly<Record<string, Vec>>, radii: Readonly<Record<string, number>>): BilldDocument {
  const points = { ...doc.sketch.points };
  const curves = { ...doc.sketch.curves };
  let changed = false;
  for (const [id, [x, y]] of Object.entries(at)) {
    const p = points[id]!;
    if (p.x === x && p.y === y) continue;
    points[id] = { id, x, y };
    changed = true;
  }
  for (const [id, r] of Object.entries(radii)) {
    const c = curves[id]!;
    if (c.kind !== 'circle' || c.r === r) continue;
    curves[id] = { ...c, r };
    changed = true;
  }
  return changed ? { ...doc, sketch: { points, curves } } : doc;
}

/** mm: a move smaller than this is no move. */
const SAME = 1e-4;

/** Did anything that is in both sketches move or change size? */
function moved(a: Sketch, b: Sketch): boolean {
  if (a === b) return false;
  for (const p of Object.values(a.points)) {
    const q = b.points[p.id];
    if (q && dist([p.x, p.y], [q.x, q.y]) > SAME) return true;
  }
  return Object.values(a.curves).some((c) => {
    const d = b.curves[c.id];
    return c.kind === 'circle' && d?.kind === 'circle' && Math.abs(c.r - d.r) > SAME;
  });
}

function sameParts(a: Sketch, b: Sketch): boolean {
  const ids = Object.keys(a.curves);
  return ids.length === Object.keys(b.curves).length && ids.every((id) => b.curves[id]);
}

/** Did any line end up pointing the other way? A sign that a big change turned the shape inside out. */
export function flipped(a: Sketch, b: Sketch): boolean {
  const dir = (s: Sketch, c: SketchCurve & { kind: 'line' }): Vec => sub([s.points[c.b]!.x, s.points[c.b]!.y], [s.points[c.a]!.x, s.points[c.a]!.y]);
  return Object.values(a.curves).some((c) => {
    const d = b.curves[c.id];
    return c.kind === 'line' && d?.kind === 'line' && dot(dir(a, c), dir(b, d)) < 0;
  });
}

export interface SketchStatus {
  /** Number of ways the whole sketch can still move. 0 is fully defined. */
  readonly dof: number;
  /** Curves that can't move or change. */
  readonly defined: ReadonlySet<string>;
}

/** Which curves are fully defined. For colouring the sketch; not needed to solve it. */
export function sketchStatus(doc: BilldDocument): SketchStatus {
  const groups = constrainedGroups(doc);
  const at = placementOf(doc.sketch);
  const defined = new Set<string>();
  const seen = new Set<string>();
  let dof = 0;
  for (const g of groups) {
    const here = pick(at, g);
    const f = freedom(g.curves, here, rulesOf(doc.sketch, g, here, here), lockedPoints(doc, g));
    dof += f.dof;
    for (const id of g.pointIds) seen.add(id);
    for (const c of g.curves) if (!f.free.has(c.id) && curvePointIds(c).every((id) => !f.free.has(id))) defined.add(c.id);
  }
  for (const c of Object.values(doc.sketch.curves)) if (findLayer(doc, c.layerId)?.locked) for (const id of curvePointIds(c)) seen.add(id);
  // Loose geometry: every point moves two ways, a circle has a size, an arc's end follows its circle.
  dof += 2 * Object.keys(doc.sketch.points).filter((id) => !seen.has(id)).length;
  for (const c of Object.values(doc.sketch.curves)) {
    if (seen.has(curvePointIds(c)[0]!)) continue;
    if (c.kind === 'circle') dof += 1;
    if (c.kind === 'arc') dof -= 1;
  }
  return { dof, defined };
}

