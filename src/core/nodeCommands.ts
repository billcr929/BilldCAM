// Commands that change a shape node by node: close gaps, join and break ends,
// add and delete nodes, and turn lines into curves and back.

import { movePoints } from './editCommands';
import { fitCurve } from './fitCurve';
import { add, bezierAt, dist, len, lerp, mul, polar, sub, TAU, type Vec } from './geometry';
import { curveEnds, findLayer, type BezierCurve, type BilldDocument, type Constraint, type LineCurve, type Pattern, type Profile, type SketchCurve, type SketchPoint, type Toolpath } from './model';
import { curvePointAt, curvesAtPoints, handleAt, leaving, openEnds, planGaps } from './nodes';
import { isSplit, loopTable, splitLoops } from './areas';
import { keyCurves, mapHoleKey, mapKey } from './keys';
import { insidePoint, pointInPolygon } from './regions';
import { changeSetups, mapSame } from './setups';
import { MIN_LENGTH, pruneOrphans } from './sketchCommands';
import { curvePolyline, resolveCurve } from './sketchQuery';
import { dropBroken } from './trim';

/** `join` moves both ends to the middle of the gap; `line` leaves them and draws a line across. */
export type CloseHow = 'join' | 'line';

export type NodeCommand =
  /** Close every gap up to `gap` mm between open ends of these curves, closest first. */
  | { readonly type: 'closeGaps'; readonly ids: readonly string[]; readonly gap: number; readonly how: CloseHow }
  /** Draw a line between the two open ends of the chain made of these curves, however far apart. */
  | { readonly type: 'closeChain'; readonly ids: readonly string[] }
  /** Join two open ends: at the middle, at `at`, or with a line between them. */
  | { readonly type: 'joinEnds'; readonly a: string; readonly b: string; readonly how: CloseHow; readonly at?: Vec }
  /** Add nodes on curves, each `t` of the way along (0 to 1), without changing their shape. */
  | { readonly type: 'insertNodes'; readonly at: readonly { readonly curveId: string; readonly t: number }[] }
  | { readonly type: 'deleteNodes'; readonly ids: readonly string[] }
  /** Separate the curves that meet at these nodes. */
  | { readonly type: 'breakNodes'; readonly ids: readonly string[] }
  | { readonly type: 'shapeNodes'; readonly ids: readonly string[]; readonly to: 'smooth' | 'corner' }
  | { readonly type: 'convertCurves'; readonly ids: readonly string[]; readonly to: 'line' | 'curve' };

type Result = { ok: true; doc: BilldDocument } | { ok: false; error: string };

class NodeError extends Error {}

/** A gap this small (mm) is a rounding error in the file, closed on import without asking. */
const ROUNDING_GAP = 1e-3;

/** A sketch being changed. Nothing in the document itself is touched. */
class Draft {
  readonly points: Record<string, SketchPoint>;
  readonly curves: Record<string, SketchCurve>;
  /** Which curves took the place of a curve, so build steps can keep hold of their shapes. */
  private readonly became = new Map<string, readonly string[]>();
  /** Lines drawn across a gap, and the curves at their two ends. */
  readonly bridges = new Map<string, readonly string[]>();
  private next: number;
  private readonly doc: BilldDocument;

  constructor(doc: BilldDocument) {
    this.doc = doc;
    this.points = { ...doc.sketch.points };
    this.curves = { ...doc.sketch.curves };
    this.next = doc.nextId;
  }

  at(id: string): Vec {
    const p = this.points[id]!;
    return [p.x, p.y];
  }
  set(id: string, p: Vec) {
    this.points[id] = { id, x: p[0], y: p[1] };
  }
  point(p: Vec): string {
    const id = `P${this.next++}`;
    this.set(id, p);
    return id;
  }
  curveId(): string {
    return `C${this.next++}`;
  }
  curve(id: string): SketchCurve {
    const c = this.curves[id];
    if (!c) throw new NodeError(`No curve ${id}`);
    const layer = findLayer(this.doc, c.layerId);
    if (layer?.locked) throw new NodeError(`${layer.name} is locked`);
    return c;
  }
  /** Curves that meet at a node, none of them locked. */
  around(node: string): SketchCurve[] {
    if (!this.points[node]) throw new NodeError(`No point ${node}`);
    const out: SketchCurve[] = [];
    for (const c of Object.values(this.curves)) for (const e of curveEnds(c) ?? []) if (e === node) out.push(this.curve(c.id));
    return out;
  }
  sketch() {
    return { points: this.points, curves: this.curves };
  }
  /** Put `pieces` in the place of curve `id`. The first piece should keep the id. */
  replace(id: string, pieces: readonly SketchCurve[]) {
    if (!pieces.some((c) => c.id === id)) delete this.curves[id];
    for (const c of pieces) this.curves[c.id] = c;
    const ids = pieces.map((c) => c.id);
    for (const [from, to] of this.became) if (to.includes(id)) this.became.set(from, to.flatMap((x) => (x === id ? ids : [x])));
    if (!this.became.has(id)) this.became.set(id, ids);
  }

  done(): Result {
    for (const c of Object.values(this.curves)) {
      if (c === this.doc.sketch.curves[c.id] || c.kind !== 'line') continue;
      if (c.a === c.b || dist(this.at(c.a), this.at(c.b)) < MIN_LENGTH) return { ok: false, error: 'A line would have no length' };
    }
    // A pattern's copy (C4~A9.2) is made again from its original, so it is replaced the same way.
    const pieces = (id: string): readonly string[] => {
      const at = id.indexOf('~');
      const [own, place] = at < 0 ? [id, ''] : [id.slice(0, at), id.slice(at)];
      return this.became.get(own)?.map((x) => x + place) ?? [id];
    };
    const patterns = this.doc.patterns.map((p): Pattern => {
      const sources = new Set(p.sources.flatMap(pieces));
      // A line across a gap in a repeated shape is repeated too.
      for (const [id, ends] of this.bridges) if (ends.every((e) => sources.has(e))) sources.add(id);
      return sources.size === p.sources.length && p.sources.every((id) => sources.has(id)) ? p : { ...p, sources: [...sources] };
    });
    const table = loopTable(this.doc);
    // An area between crossing lines names the crossings, and those change with
    // the lines: it becomes the area in its place after the edit. Only its own
    // lines count: one drawn across it later doesn't split it.
    const refind = (key: string): string => {
      const ids = keyCurves(key);
      const own = (id: string) => id.split('~')[0]!;
      if (!ids.some((id) => this.became.has(own(id)))) return key;
      const place = ids[0]!.slice(own(ids[0]!).length);
      const old = ids.every((id) => id === own(id) + place) ? table.get(mapKey(key, own)!) : undefined;
      if (!old) return key;
      const named = new Set(ids.map(own).flatMap(pieces));
      for (const [id, ends] of this.bridges) if (ends.every((e) => named.has(e))) named.add(id);
      const curves = Object.fromEntries(Object.entries(this.curves).filter(([id]) => named.has(id)));
      const p = insidePoint(old);
      const l = splitLoops({ ...this.doc, sketch: { points: this.points, curves } }, true).filter((x) => pointInPolygon(p, x.polygon)).sort((a, b) => a.area - b.area)[0];
      return l && Math.abs(l.area - old.area) < 0.1 * old.area ? mapKey(l.key, (id) => id + place)! : key;
    };
    const rename = (key: string) => (isSplit(key) ? refind(key) : [...new Set(key.split(',').flatMap(pieces))].sort().join(','));
    const profile = (p: Profile): Profile => (p.kind === 'shape' ? { ...p, key: rename(p.key) } : { ...p, key: rename(p.key), holes: p.holes.map(rename) });
    const steps = this.became.size === 0 ? this.doc.steps : this.doc.steps.map((s) => ({ ...s, profiles: s.profiles.map(profile) }));
    const sketch = pruneOrphans(this.sketch());
    const next = keepRules(this.doc, { ...this.doc, sketch, steps, patterns, nextId: this.next });
    if (this.became.size === 0) return { ok: true, doc: next };
    const keyed = (t: Toolpath, key: string) => (key === t.key ? t : { ...t, key });
    // Hand-picked toolpaths and stock name their shapes the same way.
    const renamed = changeSetups(next, {
      toolpaths: (list) => mapSame(list, (t) => (t.shapes ? { ...t, shapes: t.shapes.map(rename) } : keyed(t, mapHoleKey(t.key, rename)))),
      stock: (s) => (s.size.kind === 'shape' ? { ...s, size: { ...s.size, key: rename(s.size.key) } } : s),
      inlays: (shapes) => mapSame(shapes, rename),
    });
    return { ok: true, doc: renamed };
  }
}

/**
 * Dimensions and rounded corners after a node edit. The shape stays as the
 * edit left it: a rule it no longer meets goes, and so does the rounding of a
 * corner that isn't one any more.
 */
function keepRules(before: BilldDocument, after: BilldDocument): BilldDocument {
  if (Object.keys(after.constraints).length === 0 && after.fillets.length === 0) return after;
  const constraints = Object.fromEntries(
    Object.values(after.constraints).map((c): [string, Constraint] => {
      // The length of a line that got a node in it stays the distance between its old ends.
      const was = c.refs.length === 1 ? before.sketch.curves[c.refs[0]!] : undefined;
      const now = was && after.sketch.curves[was.id];
      const lengthOf = c.kind === 'distance' || c.kind === 'distanceX' || c.kind === 'distanceY';
      if (!lengthOf || was?.kind !== 'line' || (now?.kind === 'line' && now.a === was.a && now.b === was.b)) return [c.id, c];
      const refs = [was.a, was.b];
      return [c.id, refs.every((p) => after.sketch.points[p]) ? { ...c, refs } : c];
    }),
  );
  const meet = curvesAtPoints(after.sketch);
  const met = curvesAtPoints(before.sketch);
  const isCorner = (id: string) => {
    const at = meet.get(id) ?? [];
    return (at.length === 2 && at.every((c) => c.kind !== 'bezier')) || met.get(id)?.length !== 2;
  };
  const fillets = after.fillets.map((f) => ({ ...f, points: f.points.filter(isCorner) })).filter((f) => f.points.length > 0);
  return dropBroken({ ...after, constraints, fillets });
}

export function applyNodeCommand(doc: BilldDocument, cmd: NodeCommand): Result {
  try {
    switch (cmd.type) {
      case 'closeGaps':
        return closeGaps(doc, cmd.ids, cmd.gap, cmd.how);
      case 'closeChain':
        return closeChain(doc, cmd.ids);
      case 'joinEnds':
        return joinEnds(doc, cmd.a, cmd.b, cmd.how, cmd.at);
      case 'insertNodes': {
        if (cmd.at.length === 0) throw new NodeError('Pick the nodes at both ends');
        const d = new Draft(doc);
        for (const { curveId, t } of cmd.at) insertNode(d, curveId, t);
        return d.done();
      }
      case 'deleteNodes':
        return deleteNodes(doc, cmd.ids);
      case 'breakNodes':
        return breakNodes(doc, cmd.ids);
      case 'shapeNodes':
        return shapeNodes(doc, cmd.ids, cmd.to);
      case 'convertCurves':
        return convertCurves(doc, cmd.ids, cmd.to);
    }
  } catch (e) {
    if (e instanceof NodeError) return { ok: false, error: e.message };
    throw e;
  }
}

// ---- Closing and joining ----

function closeGaps(doc: BilldDocument, ids: readonly string[], gap: number, how: CloseHow): Result {
  if (!Number.isFinite(gap) || gap <= 0) throw new NodeError('Gap must be more than zero');
  const { pairs } = planGaps(doc, ids, gap);
  if (pairs.length === 0) throw new NodeError('No gaps that small');
  if (how === 'join') {
    const all = weld(doc, pairs.map(({ a, b }) => ({ from: a.pointId, to: b.pointId, at: lerp(a.p, b.p, 0.5) })));
    if (all.ok) return all;
  }
  // One at a time: an end that can't move (most often an arc's) gets a line across the gap instead.
  let now = doc;
  let closed = 0;
  let error = '';
  for (const { a, b, gap: g } of pairs) {
    const ways: CloseHow[] = how === 'join' || g < 2 * MIN_LENGTH ? ['join', 'line'] : ['line', 'join'];
    for (const way of ways) {
      const r = joinEnds(now, a.pointId, b.pointId, way);
      if (r.ok) {
        now = r.doc;
        closed++;
        break;
      }
      error = r.error;
    }
  }
  return closed > 0 ? { ok: true, doc: now } : { ok: false, error };
}

function closeChain(doc: BilldDocument, ids: readonly string[]): Result {
  const ends = openEnds(doc, ids);
  if (ends.length === 0) throw new NodeError('Already closed');
  if (ends.length !== 2) throw new NodeError(`${ends.length} open ends; pick two and join them`);
  const [a, b] = ends as [(typeof ends)[0], (typeof ends)[0]];
  if (a.curveId === b.curveId && doc.sketch.curves[a.curveId]?.kind === 'line') throw new NodeError('One line can’t close');
  return joinEnds(doc, a.pointId, b.pointId, dist(a.p, b.p) < 2 * ROUNDING_GAP ? 'join' : 'line');
}

function joinEnds(doc: BilldDocument, a: string, b: string, how: CloseHow, at?: Vec): Result {
  const d = new Draft(doc);
  const atA = d.around(a);
  const atB = d.around(b);
  if (a === b || atA.length !== 1 || atB.length !== 1) throw new NodeError('Pick two open ends');
  if (how === 'join') return weld(doc, [{ from: a, to: b, at: at ?? lerp(d.at(a), d.at(b), 0.5) }]);
  if (atA[0] === atB[0] && atA[0]!.kind === 'line') throw new NodeError('One line can’t close');
  const id = d.curveId();
  d.curves[id] = { id, layerId: atA[0]!.layerId, kind: 'line', a, b };
  d.bridges.set(id, [atA[0]!.id, atB[0]!.id]);
  return d.done();
}

/** Bring pairs of ends together: both move to `at` and become one point. */
function weld(doc: BilldDocument, pairs: readonly { from: string; to: string; at: Vec }[]): Result {
  const moved = movePoints(doc, {
    type: 'movePoints',
    moves: pairs.flatMap(({ from, to, at }) => [from, to].map((id) => ({ id, x: at[0], y: at[1] }))),
  });
  if (!moved.ok) return moved;
  const into = new Map(pairs.map((p) => [p.from, p.to]));
  const to = (id: string) => into.get(id) ?? id;
  // X/Y zero set on an end that moves goes with it.
  const zeroed = changeSetups(moved.doc, { stock: (s) => (s.xyZero.kind === 'point' && into.has(s.xyZero.pointId) ? { ...s, xyZero: { ...s.xyZero, pointId: to(s.xyZero.pointId) } } : s) });
  const constraints = Object.fromEntries(Object.entries(moved.doc.constraints).map(([id, c]): [string, Constraint] => [id, c.refs.some((r) => into.has(r)) ? { ...c, refs: c.refs.map(to) } : c]));
  const patterns = moved.doc.patterns.map((p) => (p.layout.kind === 'circle' && p.layout.pointId !== undefined ? { ...p, layout: { ...p.layout, pointId: to(p.layout.pointId) } } : p));
  const d = new Draft({ ...zeroed, constraints, patterns });
  for (const c of Object.values(d.curves)) {
    if (c.kind === 'line' && (into.has(c.a) || into.has(c.b))) d.curves[c.id] = { ...c, a: to(c.a), b: to(c.b) };
    else if (c.kind === 'bezier' && (into.has(c.a) || into.has(c.b))) d.curves[c.id] = { ...c, a: to(c.a), b: to(c.b) };
    else if (c.kind === 'arc' && (into.has(c.start) || into.has(c.end))) d.curves[c.id] = { ...c, start: to(c.start), end: to(c.end) };
  }
  return d.done();
}

/**
 * After an import: drop curves drawn twice in the same place (a fill and its
 * outline saved as two shapes), then close gaps left by the file's rounding.
 */
export function tidyImport(doc: BilldDocument, layerId: string): BilldDocument {
  const seen = new Set<string>();
  const curves: Record<string, SketchCurve> = {};
  const name = (p: Vec) => `${Math.round(p[0] * 1000)},${Math.round(p[1] * 1000)}`;
  const fresh: string[] = [];
  for (const c of Object.values(doc.sketch.curves)) {
    if (c.layerId === layerId) {
      const r = resolveCurve(doc.sketch, c);
      let key: string;
      if (r.kind === 'circle') key = `o ${name(r.center)} ${Math.round(r.r * 1000)}`;
      else if (r.kind === 'arc') key = `a ${name(r.center)} ${name(r.start)} ${name(r.end)}`;
      else {
        const pts = (r.kind === 'line' ? [r.a, r.b] : [r.a, r.c1, r.c2, r.b]).map(name);
        const back = [...pts].reverse();
        key = [pts.join(' '), back.join(' ')].sort()[0]!;
      }
      if (seen.has(key)) continue;
      seen.add(key);
      fresh.push(c.id);
    }
    curves[c.id] = c;
  }
  const clean = { ...doc, sketch: pruneOrphans({ points: doc.sketch.points, curves }) };
  if (planGaps(clean, fresh, ROUNDING_GAP).pairs.length === 0) return clean;
  const r = closeGaps(clean, fresh, ROUNDING_GAP, 'join');
  return r.ok ? r.doc : clean;
}

// ---- Adding, deleting and breaking nodes ----

/** Cut a Bézier in two at t; the pieces follow exactly the same path. */
function splitBezier(p: readonly [Vec, Vec, Vec, Vec], t: number) {
  const m01 = lerp(p[0], p[1], t);
  const m12 = lerp(p[1], p[2], t);
  const m23 = lerp(p[2], p[3], t);
  const m012 = lerp(m01, m12, t);
  const m123 = lerp(m12, m23, t);
  return { m01, m012, mid: bezierAt(p[0], p[1], p[2], p[3], t), m123, m23 };
}

function insertNode(d: Draft, curveId: string, t: number) {
  const c = d.curve(curveId);
  if (!(t >= 0 && t <= 1)) throw new NodeError('Not on the curve');
  const r = resolveCurve(d.sketch(), c);
  if (c.kind === 'circle') {
    circleToCurves(d, c.id, t);
    return;
  }
  const [from, to] = curveEnds(c)!;
  const p = curvePointAt(r, t);
  if (dist(p, d.at(from)) < MIN_LENGTH || dist(p, d.at(to)) < MIN_LENGTH) throw new NodeError('There is a node here already');
  const id = d.curveId();
  const node = d.point(p);
  if (c.kind === 'line') d.replace(c.id, [{ ...c, b: node }, { ...c, id, a: node }]);
  else if (c.kind === 'arc') d.replace(c.id, [{ ...c, end: node }, { ...c, id, start: node }]);
  else if (r.kind === 'bezier') {
    const s = splitBezier([r.a, r.c1, r.c2, r.b], t);
    d.replace(c.id, [
      { ...c, c1: d.point(s.m01), c2: d.point(s.m012), b: node },
      { ...c, id, a: node, c1: d.point(s.m123), c2: d.point(s.m23) },
    ]);
  }
}

/** Put a line or curve where two curves met at a deleted node, following them as closely as it can. */
function deleteNodes(doc: BilldDocument, ids: readonly string[]): Result {
  if (ids.length === 0) throw new NodeError('No nodes selected');
  const d = new Draft(doc);
  // Whole shapes with every node picked are simply removed.
  const picked = new Set(ids);
  const whole = new Set<string>();
  const at = curvesAtPoints(doc.sketch);
  for (const id of ids) {
    if (whole.has(id)) continue;
    const nodes = new Set([id]);
    for (const n of nodes) for (const c of at.get(n) ?? []) for (const e of curveEnds(c)!) nodes.add(e);
    if ([...nodes].every((n) => picked.has(n))) for (const n of nodes) whole.add(n);
  }
  for (const id of whole) for (const c of d.around(id)) delete d.curves[c.id];
  for (const id of ids) if (!whole.has(id)) deleteNode(d, id);
  return d.done();
}

function deleteNode(d: Draft, node: string) {
  const around = d.around(node);
  if (around.length === 0) return;
  if (around.length === 1) {
    delete d.curves[around[0]!.id];
    return;
  }
  if (around.length > 2) throw new NodeError('More than two lines meet here');
  const [c1, c2] = around as [SketchCurve, SketchCurve];
  if (c1 === c2) {
    delete d.curves[c1.id];
    return;
  }
  const far = (c: SketchCurve) => curveEnds(c)!.find((e) => e !== node)!;
  const a = far(c1);
  const b = far(c2);
  const { id, layerId } = c1;
  if (c1.kind === 'line' && c2.kind === 'line') {
    const doubled = Object.values(d.curves).some((o) => o.kind === 'line' && ((o.a === a && o.b === b) || (o.a === b && o.b === a)));
    if (a === b || doubled) throw new NodeError('Too few nodes left to make a shape');
    d.replace(id, [{ id, layerId, kind: 'line', a, b }]);
  } else {
    if (a === b) throw new NodeError('Too few nodes left to make a shape');
    const run = (c: SketchCurve, from: string): Vec[] => {
      const r = resolveCurve(d.sketch(), c);
      const pts = curvePolyline(r, 0.005);
      return evenly(curveEnds(c)![0] === from ? pts : [...pts].reverse(), 40);
    };
    const pts = [...run(c1, a), ...run(c2, node).slice(1)];
    const leave = leaving(d.sketch(), c1, a);
    const arrive = leaving(d.sketch(), c2, b);
    if (!leave || !arrive) throw new NodeError('This node can’t be deleted');
    const [h1, h2] = fitCurve(pts, leave, arrive);
    d.replace(id, [{ id, layerId, kind: 'bezier', a, c1: d.point(h1), c2: d.point(h2), b }]);
  }
  d.replace(c2.id, [d.curves[id]!]);
  delete d.points[node];
}

/** `n` + 1 points evenly spaced along a chain of points. */
function evenly(pts: readonly Vec[], n: number): Vec[] {
  const along = [0];
  for (let i = 1; i < pts.length; i++) along.push(along[i - 1]! + dist(pts[i - 1]!, pts[i]!));
  const total = along[along.length - 1]!;
  const out: Vec[] = [pts[0]!];
  for (let k = 1, i = 1; k < n; k++) {
    const want = (total * k) / n;
    while (i < pts.length - 1 && along[i]! < want) i++;
    const span = along[i]! - along[i - 1]!;
    out.push(lerp(pts[i - 1]!, pts[i]!, span > 0 ? (want - along[i - 1]!) / span : 0));
  }
  out.push(pts[pts.length - 1]!);
  return out;
}

function breakNodes(doc: BilldDocument, ids: readonly string[]): Result {
  const d = new Draft(doc);
  let broken = 0;
  for (const node of new Set(ids)) {
    // The first end keeps the point; every other end gets its own, in the same place.
    let first = true;
    const own = (e: string): string => {
      if (e !== node) return e;
      if (first) {
        first = false;
        return e;
      }
      broken++;
      return d.point(d.at(node));
    };
    for (const id of new Set(d.around(node).map((c) => c.id))) {
      const c = d.curves[id]!;
      if (c.kind === 'arc') d.curves[id] = { ...c, start: own(c.start), end: own(c.end) };
      else if (c.kind !== 'circle') d.curves[id] = { ...c, a: own(c.a), b: own(c.b) };
    }
  }
  if (broken === 0) throw new NodeError('Nothing is joined here');
  return d.done();
}

// ---- Smooth, corner, line, curve ----

function toCurve(d: Draft, id: string) {
  const c = d.curve(id);
  if (c.kind === 'bezier') return;
  if (c.kind === 'circle') return circleToCurves(d, id, 0);
  if (c.kind === 'line') return d.replace(id, [lineToCurve(d, c)]);
  const r = resolveCurve(d.sketch(), c);
  if (r.kind !== 'arc') return;
  d.replace(id, arcPieces(d, c, r.center, r.r, r.a0, r.sweep, c.start, c.end));
}

function lineToCurve(d: Draft, c: LineCurve): BezierCurve {
  const { id, layerId, a, b } = c;
  return { id, layerId, kind: 'bezier', a, c1: d.point(lerp(d.at(a), d.at(b), 1 / 3)), c2: d.point(lerp(d.at(a), d.at(b), 2 / 3)), b };
}

/** A circle as four curves, with a node `t` of the way round. */
function circleToCurves(d: Draft, id: string, t: number) {
  const c = d.curve(id);
  if (c.kind !== 'circle') return;
  const center = d.at(c.center);
  const start = d.point(polar(center, c.r, t * TAU));
  d.replace(id, arcPieces(d, c, center, c.r, t * TAU, TAU, start, start));
}

/** Curves that follow an arc to within 0.03% of its radius, each an eighth to a quarter turn. */
function arcPieces(d: Draft, c: SketchCurve, center: Vec, r: number, a0: number, sweep: number, start: string, end: string): BezierCurve[] {
  const n = Math.max(1, Math.ceil(sweep / (Math.PI / 2) - 1e-9));
  const step = sweep / n;
  const k = (4 / 3) * Math.tan(step / 4) * r;
  const out: BezierCurve[] = [];
  let from = start;
  for (let i = 0; i < n; i++) {
    const [t0, t1] = [a0 + i * step, a0 + (i + 1) * step];
    const to = i === n - 1 ? end : d.point(polar(center, r, t1));
    const c1 = d.point(add(polar(center, r, t0), [-k * Math.sin(t0), k * Math.cos(t0)]));
    const c2 = d.point(add(polar(center, r, t1), [k * Math.sin(t1), -k * Math.cos(t1)]));
    out.push({ id: i === 0 ? c.id : d.curveId(), layerId: c.layerId, kind: 'bezier', a: from, c1, c2, b: to });
    from = to;
  }
  return out;
}

function convertCurves(doc: BilldDocument, ids: readonly string[], to: 'line' | 'curve'): Result {
  if (ids.length === 0) throw new NodeError('Pick the nodes at both ends');
  const d = new Draft(doc);
  for (const id of ids) {
    const c = d.curve(id);
    if (to === 'curve') toCurve(d, id);
    else {
      const ends = curveEnds(c);
      if (!ends || ends[0] === ends[1]) throw new NodeError('A closed curve can’t become one line');
      d.replace(id, [{ id, layerId: c.layerId, kind: 'line', a: ends[0], b: ends[1] }]);
    }
  }
  return d.done();
}

function shapeNodes(doc: BilldDocument, ids: readonly string[], to: 'smooth' | 'corner'): Result {
  const d = new Draft(doc);
  let changed = 0;
  for (const node of new Set(ids)) {
    const around = d.around(node);
    if (to === 'corner') {
      for (const c of around) {
        if (c.kind !== 'bezier' || c.a === c.b) continue;
        d.set(handleAt(c, node), lerp(d.at(node), d.at(c.a === node ? c.b : c.a), 1 / 3));
        changed++;
      }
      continue;
    }
    if (around.length !== 2) {
      if (ids.length === 1) throw new NodeError(around.length < 2 ? 'An open end can’t be smooth' : 'More than two lines meet here');
      continue;
    }
    smoothNode(d, node);
    changed++;
  }
  if (changed === 0) throw new NodeError('Nothing to change here');
  return d.done();
}

/** Line the two sides up through the node. A line next to a curve stays a line and the curve follows it. */
function smoothNode(d: Draft, node: string) {
  for (const c of d.around(node)) if (c.kind === 'arc') toCurve(d, c.id);
  if (d.around(node).every((c) => c.kind === 'line')) for (const c of d.around(node)) toCurve(d, c.id);
  const [p, q] = d.around(node) as [SketchCurve, SketchCurve];
  const n = d.at(node);
  // Each side's handle, or null for a line, and the way that side leaves the node.
  const same = p === q && p.kind === 'bezier';
  const hp = p.kind === 'bezier' ? handleAt(p, node) : null;
  const hq = same ? p.c2 : q.kind === 'bezier' ? handleAt(q, node) : null;
  const way = (h: string | null, c: SketchCurve): Vec => {
    const v = h ? sub(d.at(h), n) : null;
    return v && len(v) > 1e-9 ? mul(v, 1 / len(v)) : leaving(d.sketch(), c, node) ?? [1, 0];
  };
  const u = way(hp, p);
  const v = way(hq, q);
  let dir: Vec;
  if (!hp) dir = u;
  else if (!hq) dir = mul(v, -1);
  else {
    const s = sub(u, v);
    // A cusp, both sides leaving the same way: go straight across it.
    dir = len(s) < 1e-6 ? [-u[1], u[0]] : mul(s, 1 / len(s));
  }
  const reach = (h: string, c: SketchCurve) => {
    const now = dist(d.at(h), n);
    if (now > 1e-9) return now;
    const [a, b] = curveEnds(c)!;
    return dist(d.at(a), d.at(b)) / 3 || 1;
  };
  if (hp) d.set(hp, add(n, mul(dir, reach(hp, p))));
  if (hq) d.set(hq, add(n, mul(dir, -reach(hq, q))));
}
