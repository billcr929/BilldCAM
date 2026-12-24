// Commands for dimensions and constraints. Called from applyCommand.

import { angleFlip, isDimension, measure, orderRefs, placementOf, refPoints, ruleFor } from './constraints';
import { addsAnything } from './freedom';
import { cross, type Vec } from './geometry';
import { labelAt } from './dimensionPlace';
import { inferred, inferredFor, type Inferred } from './infer';
import {
  X_AXIS,
  curvePointIds,
  findLayer,
  type BilldDocument,
  type Constraint,
  type Dimension,
  type DimensionKind,
  type GeometricKind,
  type SketchCurve,
  type SketchPoint,
} from './model';
import { MIN_LENGTH, pruneOrphans, type DrawnSize } from './sketchCommands';
import { CONFLICT, constrainedGroups, flipped, lockedPoints, settle, type SettleResult } from './settle';
import { solverReady } from './solver';

/**
 * `infer`: a shape that has no constraints yet first gets the ones it was
 * drawn with (level and upright lines, square corners, smooth joins).
 */
export type ConstraintCommand =
  /** Two points become one point, so the curves on them are joined and can close an area. */
  | { readonly type: 'addConstraint'; readonly kind: GeometricKind; readonly refs: readonly string[]; readonly infer?: boolean }
  | {
      readonly type: 'addDimension';
      readonly kind: DimensionKind;
      readonly refs: readonly string[];
      /** mm or degrees. Left out: the size it has now. */
      readonly value?: number;
      /** Only show the size. */
      readonly reference?: boolean;
      /** If the size is already set by something else, add it as a reference instead of refusing. */
      readonly orReference?: boolean;
      /** Angles only; left out: the corner the lines make now. */
      readonly flip?: readonly [boolean, boolean];
      readonly label?: readonly [number, number];
      readonly infer?: boolean;
      /** The equation `value` comes from. */
      readonly expr?: string;
    }
  /** `expr` is the equation the value comes from; without it the dimension keeps none. */
  | { readonly type: 'setDimension'; readonly id: string; readonly value: number; readonly expr?: string }
  /** Turn a dimension into a reference, or a reference into a dimension at the size it reads now. */
  | { readonly type: 'setDimensionReference'; readonly id: string; readonly reference: boolean }
  /** Where the number is shown. Changes nothing else. */
  | { readonly type: 'moveDimension'; readonly id: string; readonly label: readonly [number, number] }
  | { readonly type: 'deleteConstraints'; readonly ids: readonly string[] };

export const DEFINED = 'Already set by other dimensions or constraints';

const fail = (error: string): SettleResult => ({ ok: false, error });

export function applyConstraintCommand(doc: BilldDocument, cmd: ConstraintCommand): SettleResult {
  switch (cmd.type) {
    case 'addConstraint': {
      const refs = orderRefs(doc.sketch, cmd.kind, cmd.refs);
      if (!refs || isDimension({ id: '', kind: cmd.kind, refs })) return fail(`Can’t put ${cmd.kind === 'pointOn' ? 'point on' : cmd.kind} on that`);
      if (cmd.kind === 'coincident' && refs.every((id) => doc.sketch.points[id])) return joinPoints(doc, refs[0]!, refs[1]!);
      if (!cmd.infer) return add(doc, { id: `K${doc.nextId}`, kind: cmd.kind, refs });
      const base = withInferred(doc, refs);
      const r = add(base, { id: `K${base.nextId}`, kind: cmd.kind, refs });
      // It may be one of those just worked out from the drawing.
      return !r.ok && r.error === DEFINED && base !== doc ? { ok: true, doc: base } : r;
    }

    case 'addDimension': {
      let refs = orderRefs(doc.sketch, cmd.kind, cmd.refs);
      if (!refs || !isDimension({ id: '', kind: cmd.kind, refs, value: null })) return fail(`Can’t put ${LABEL[cmd.kind]} on that`);
      let flip: readonly [boolean, boolean] | undefined;
      if (cmd.kind === 'angle') {
        const auto = angleFlip(doc.sketch, refs);
        if (!auto) return fail('The lines are parallel');
        flip = cmd.flip ?? auto;
      }
      if (cmd.kind === 'distance' && refs.length === 2 && refs.every((id) => isLine(doc, id))) {
        if (!parallel(doc, refs[0]!, refs[1]!)) return fail('The lines are not parallel');
        refs = lowerLeftFirst(doc, refs);
      }
      if (cmd.infer) doc = withInferred(doc, refs);
      const base = { id: `K${doc.nextId}`, kind: cmd.kind, refs, ...(flip ? { flip } : {}), ...(cmd.label ? { label: cmd.label } : {}) };
      const now = measure(doc.sketch, base);
      if (cmd.reference) return { ok: true, doc: withConstraint(doc, { ...base, value: null }) };
      const value = cmd.value ?? now;
      const bad = badValue(cmd.kind, value) ?? badValue(cmd.kind, now);
      if (bad) return fail(bad);
      const r = addDriving(doc, { ...base, value: now, ...(cmd.expr ? { expr: cmd.expr } : {}) }, value);
      if (!r.ok && r.error === DEFINED && cmd.orReference) return { ok: true, doc: withConstraint(doc, { ...base, value: null }) };
      return !r.ok && r.error === DEFINED && Math.abs(value - now) > 1e-6 ? fail(CONFLICT) : r;
    }

    case 'setDimension': {
      const d = doc.constraints[cmd.id];
      if (!d || !isDimension(d)) return fail(`No dimension ${cmd.id}`);
      if (d.value === null) return fail('A reference dimension only shows the size');
      const bad = badValue(d.kind, cmd.value);
      if (bad) return fail(bad);
      const { expr: _old, ...rest } = d;
      return resize(doc, cmd.expr ? { ...rest, expr: cmd.expr } : rest, cmd.value);
    }

    case 'setDimensionReference': {
      const d = doc.constraints[cmd.id];
      if (!d || !isDimension(d)) return fail(`No dimension ${cmd.id}`);
      if (cmd.reference === (d.value === null)) return { ok: true, doc };
      if (cmd.reference) {
        const { expr: _old, ...rest } = d;
        return { ok: true, doc: withConstraint(doc, { ...rest, value: null }) };
      }
      const value = measure(doc.sketch, d);
      const bad = badValue(d.kind, value);
      if (bad) return fail(bad);
      return addDriving(without(doc, [d.id]), { ...d, value }, value);
    }

    case 'moveDimension': {
      const d = doc.constraints[cmd.id];
      if (!d || !isDimension(d)) return fail(`No dimension ${cmd.id}`);
      if (!cmd.label.every(Number.isFinite)) return fail('Not a position');
      return { ok: true, doc: withConstraint(doc, { ...d, label: cmd.label }) };
    }

    case 'deleteConstraints': {
      if (!cmd.ids.some((id) => doc.constraints[id])) return fail('Nothing to delete');
      return { ok: true, doc: without(doc, cmd.ids) };
    }
  }
}

const LABEL: Record<DimensionKind, string> = {
  distance: 'a distance',
  distanceX: 'a horizontal distance',
  distanceY: 'a vertical distance',
  radius: 'a radius',
  diameter: 'a diameter',
  angle: 'an angle',
};

function badValue(kind: DimensionKind, v: number): string | null {
  if (!Number.isFinite(v)) return 'Not a number';
  if (kind === 'angle') return v > 1e-3 && v < 180 - 1e-3 ? null : 'Angle must be between 0 and 180';
  return v >= MIN_LENGTH ? null : 'Size must be more than zero';
}

/** Add or replace one constraint, moving nothing. */
function withConstraint(doc: BilldDocument, c: Constraint): BilldDocument {
  const isNew = !doc.constraints[c.id];
  return { ...doc, constraints: { ...doc.constraints, [c.id]: c }, nextId: isNew && c.id === `K${doc.nextId}` ? doc.nextId + 1 : doc.nextId };
}

function without(doc: BilldDocument, ids: readonly string[]): BilldDocument {
  const gone = new Set(ids);
  return { ...doc, constraints: Object.fromEntries(Object.entries(doc.constraints).filter(([id]) => !gone.has(id))) };
}

const withInferred = (doc: BilldDocument, refs: readonly string[]): BilldDocument => withAll(doc, inferred(doc, refs));

function withAll(doc: BilldDocument, list: readonly Inferred[]): BilldDocument {
  for (const c of list) {
    const r = add(doc, { id: `K${doc.nextId}`, ...c });
    if (r.ok) doc = r.doc; // the last corner of a square follows from the others
  }
  return doc;
}

/** Add a driving constraint and move the sketch to meet it. Refused if it can't be met, or says nothing new. */
function add(doc: BilldDocument, c: Constraint): SettleResult {
  if (!solverReady()) return fail('The constraint solver did not load');
  const r = settle(doc, withConstraint(doc, c), { hold: anchor(doc, c) });
  if (!r.ok) return r;
  const group = constrainedGroups(r.doc).find((g) => g.constraints.some((k) => k.id === c.id))!;
  const all = placementOf(r.doc.sketch);
  const at = {
    points: Object.fromEntries(group.pointIds.map((id) => [id, all.points[id]!])),
    radii: Object.fromEntries(group.curves.filter((k) => k.kind === 'circle').map((k) => [k.id, all.radii[k.id]!])),
  };
  const rule = (k: Constraint) => ruleFor(r.doc.sketch, k, at, at, group.constraints);
  const others = group.constraints.filter((k) => k.id !== c.id).map(rule);
  return addsAnything(group.curves, at, others, rule(c), lockedPoints(r.doc, group)) ? r : fail(DEFINED);
}

/**
 * Dimensions for the sizes typed while drawing `made` (the command's curves, in
 * order). They are drawn at those sizes, so nothing moves; a size that can't be
 * kept is left out rather than losing the shape.
 */
export function keepSizes(doc: BilldDocument, made: readonly string[], sizes: readonly DrawnSize[]): BilldDocument {
  const joinsHeld = constrainedGroups(doc).some((g) => g.curves.some((c) => made.includes(c.id)));
  if (!joinsHeld && sizes.length === 0) return doc;
  doc = withAll(doc, joinsHeld ? inferredFor(doc, made) : inferred(doc, made));
  for (const s of sizes) {
    const id = made[s.curve]!;
    const refs = s.kind === 'angle' ? [id, X_AXIS] : [id];
    // A level or upright line already keeps its angle.
    if (s.kind === 'angle' && s.value % 90 === 0) continue;
    // Read from the end drawn first, whichever end is nearer the axis.
    const flip = s.kind === 'angle' ? { flip: [false, false] as const } : {};
    const label = labelAt(doc.sketch, { kind: s.kind, refs, ...flip }, s.at);
    const r = applyConstraintCommand(doc, { type: 'addDimension', kind: s.kind, refs, value: s.value, ...flip, label, orReference: true, ...(s.expr ? { expr: s.expr } : {}) });
    if (r.ok) doc = r.doc;
  }
  return doc;
}

/** Add a dimension at the size it has now, then bring it to `value`. */
function addDriving(doc: BilldDocument, d: Dimension, value: number): SettleResult {
  let base = doc;
  if (d.kind === 'distance' && d.refs.length === 2 && d.refs.every((id) => isLine(doc, id))) {
    // The distance between two lines only means something while they stay parallel.
    const r = add(doc, { id: `K${doc.nextId}`, kind: 'parallel', refs: d.refs });
    if (r.ok) {
      base = r.doc;
      d = { ...d, id: d.id === `K${doc.nextId}` ? `K${base.nextId}` : d.id };
    } else if (r.error !== DEFINED) return r;
  }
  const r = add(base, d);
  return r.ok ? resize(r.doc, d, value) : r;
}

/** Change a dimension. A big change that would turn the shape inside out is made in small steps. */
function resize(doc: BilldDocument, d: Dimension, value: number): SettleResult {
  const from = d.value!;
  if (value === from) return { ok: true, doc: (doc.constraints[d.id] as Dimension | undefined)?.expr === d.expr ? doc : withConstraint(doc, d) };
  const step = (base: BilldDocument, v: number) => settle(base, withConstraint(base, { ...d, value: v }), { hold: anchor(base, d) });
  const direct = step(doc, value);
  if (direct.ok && !flipped(doc.sketch, direct.doc.sketch)) return direct;
  const STEPS = 16;
  let at = doc;
  for (let i = 1; i <= STEPS; i++) {
    const r = step(at, i === STEPS ? value : from + ((value - from) * i) / STEPS);
    if (!r.ok) return direct;
    at = r.doc;
  }
  return { ok: true, doc: at };
}

const isLine = (doc: BilldDocument, id: string): boolean => !doc.sketch.points[id] && (doc.sketch.curves[id]?.kind === 'line' || id === 'xAxis' || id === 'yAxis');

function lineEnds(doc: BilldDocument, id: string): [Vec, Vec] {
  const c = doc.sketch.curves[id];
  if (c?.kind !== 'line') return [[0, 0], id === 'xAxis' ? [1, 0] : [0, 1]];
  const at = (p: string): Vec => [doc.sketch.points[p]!.x, doc.sketch.points[p]!.y];
  return [at(c.a), at(c.b)];
}

function parallel(doc: BilldDocument, a: string, b: string): boolean {
  const dir = (id: string): Vec => {
    const [p, q] = lineEnds(doc, id);
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
    return [(q[0] - p[0]) / l, (q[1] - p[1]) / l];
  };
  return Math.abs(cross(dir(a), dir(b))) < 1e-3;
}

/** Left before right, then bottom before top. */
const before = (p: Vec, q: Vec): boolean => (Math.abs(p[0] - q[0]) > 1e-6 ? p[0] < q[0] : p[1] <= q[1]);

function lowerLeftFirst(doc: BilldDocument, lines: readonly string[]): string[] {
  const mid = (id: string): Vec => {
    const [p, q] = lineEnds(doc, id);
    return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  };
  const [a, b] = lines as [string, string];
  // An axis can't move, so it is always the side to measure from.
  if (!doc.sketch.curves[b] || (doc.sketch.curves[a] && !before(mid(a), mid(b)))) return [b, a];
  return [a, b];
}

/**
 * What stays put when a constraint moves things: the left or bottom end of a
 * size, the centre of a circle, the first thing picked.
 */
function anchor(doc: BilldDocument, c: Constraint): string[] {
  const { sketch } = doc;
  const [a, b, line] = c.refs as [string, string | undefined, string | undefined];
  const lowerLeft = (p: string, q: string): string[] => {
    const at = (id: string): Vec => (sketch.points[id] ? [sketch.points[id]!.x, sketch.points[id]!.y] : [0, 0]);
    return [before(at(p), at(q)) ? p : q].filter((id) => sketch.points[id]);
  };
  const curve = sketch.curves[a];
  switch (c.kind) {
    case 'radius':
    case 'diameter':
      return curve?.kind === 'circle' || curve?.kind === 'arc' ? [curve.center] : [];
    case 'distance':
    case 'distanceX':
    case 'distanceY':
      if (b === undefined) return curve?.kind === 'line' ? lowerLeft(curve.a, curve.b) : [];
      if (sketch.points[b] || b === 'origin') return lowerLeft(a, b);
      return refPoints(sketch, sketch.points[a] ? b : a);
    case 'coincident':
    case 'pointOn':
    case 'midpoint':
      return refPoints(sketch, b!);
    case 'symmetric':
      return [a, ...refPoints(sketch, line!)];
    case 'horizontal':
    case 'vertical':
    case 'fix':
      return b === undefined ? [] : [a].filter((id) => sketch.points[id]);
    default:
      return refPoints(sketch, a);
  }
}

/** Bring two points together and make them one. */
function joinPoints(doc: BilldDocument, keep: string, gone: string): SettleResult {
  for (const c of Object.values(doc.sketch.curves)) {
    const l = findLayer(doc, c.layerId);
    if (l?.locked && curvePointIds(c).includes(gone)) return fail(`${l.name} is locked`);
  }
  const p = doc.sketch.points[keep]!;
  const q = doc.sketch.points[gone]!;
  let near = doc;
  if (p.x !== q.x || p.y !== q.y) {
    if (Object.keys(doc.constraints).length === 0 && !Object.values(doc.sketch.curves).some((c) => c.kind === 'arc' && curvePointIds(c).includes(gone))) {
      near = { ...doc, sketch: { ...doc.sketch, points: { ...doc.sketch.points, [gone]: { id: gone, x: p.x, y: p.y } } } };
    } else {
      const r = add(doc, { id: `K${doc.nextId}`, kind: 'coincident', refs: [keep, gone] });
      if (!r.ok) return r;
      near = { ...without(r.doc, [`K${doc.nextId}`]), nextId: doc.nextId };
    }
  }
  const swap = (id: string) => (id === gone ? keep : id);
  const curves: Record<string, SketchCurve> = {};
  for (const c of Object.values(near.sketch.curves)) {
    const ids = curvePointIds(c);
    if (ids.includes(keep) && ids.includes(gone) && !(c.kind === 'bezier' && [c.a, c.b].includes(keep) && [c.a, c.b].includes(gone))) return fail('A curve can’t close on itself like that');
    curves[c.id] = ids.includes(gone) ? withPoints(c, swap) : c;
  }
  const points: Record<string, SketchPoint> = { ...near.sketch.points };
  const constraints = Object.fromEntries(Object.entries(near.constraints).map(([id, c]) => [id, c.refs.includes(gone) ? { ...c, refs: c.refs.map(swap) } : c]));
  const fillets = near.fillets.map((f) => (f.points.includes(gone) ? { ...f, points: [...new Set(f.points.map(swap))] } : f));
  return settle(doc, { ...near, sketch: pruneOrphans({ points, curves }), constraints, fillets });
}

function withPoints(c: SketchCurve, f: (id: string) => string): SketchCurve {
  switch (c.kind) {
    case 'line':
      return { ...c, a: f(c.a), b: f(c.b) };
    case 'arc':
      return { ...c, center: f(c.center), start: f(c.start), end: f(c.end) };
    case 'circle':
      return { ...c, center: f(c.center) };
    case 'bezier':
      return { ...c, a: f(c.a), c1: f(c.c1), c2: f(c.c2), b: f(c.b) };
  }
}
