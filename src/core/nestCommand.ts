// Commands for nesting. The layout is worked out elsewhere (src/nest); this
// puts it into the job as one undo step: parts move with everything drawn on
// them, and extra copies get their own curves and join the steps and
// toolpaths of the part they were copied from.

import { apply, type Affine } from './editCommands';
import type { Vec } from './geometry';
import { carryPatterns, loosenPatterns } from './patterns';
import { keyCurves, mapKey } from './keys';
import { changeSetups } from './setups';
import { finishedSketch } from './fillets';
import { rulesAfterMove } from './trim';
import { curveEnds, curvePointIds, findLayer, type BilldDocument, type Constraint, type Profile, type Sheets, type SketchCurve, type SketchPoint, type Toolpath } from './model';

export interface NestMove {
  /** Every curve of the part. */
  readonly ids: readonly string[];
  /** A turn and a move; never a flip or a change of size. */
  readonly m: Affine;
  /** Leave the part where it is and put a copy there instead. */
  readonly copy: boolean;
}

export interface ApplyNest {
  readonly type: 'applyNest';
  readonly sheets: Sheets;
  readonly moves: readonly NestMove[];
  /**
   * New feature keys for toolpaths whose feature is known by its place. Where
   * two end up with the same key, the first cuts for both.
   */
  readonly rekey?: Readonly<Record<string, string>>;
}

/** Which sheet the toolpaths, simulation and stock outline show. */
export interface SetActiveSheet {
  readonly type: 'setActiveSheet';
  readonly index: number;
}

type Result = { ok: true; doc: BilldDocument } | { ok: false; error: string };

export function checkSheets(s: Sheets): string | null {
  const b = s.box;
  if (!Number.isInteger(s.count) || s.count < 1) return 'There must be at least one sheet';
  if (!Number.isInteger(s.active) || s.active < 0 || s.active >= s.count) return 'No such sheet';
  if (![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite) || b.maxX <= b.minX || b.maxY <= b.minY) return 'Sheet width and length must be more than zero';
  if (!Number.isFinite(s.pitch) || s.pitch < b.maxX - b.minX) return 'The sheets would overlap';
  return null;
}

export function setActiveSheet(doc: BilldDocument, cmd: SetActiveSheet): Result {
  if (!doc.sheets) return { ok: false, error: 'No such sheet' };
  const sheets = { ...doc.sheets, active: cmd.index };
  const err = checkSheets(sheets);
  return err ? { ok: false, error: err } : { ok: true, doc: { ...doc, sheets } };
}

/** A turn and a move only: anything else would change the part's size or flip it over. */
function rigid(m: Affine): boolean {
  const [a, b, c, d] = m;
  return m.every(Number.isFinite) && Math.abs(a - d) < 1e-9 && Math.abs(b + c) < 1e-9 && Math.abs(a * d - b * c - 1) < 1e-9;
}

export function applyNest(before: BilldDocument, cmd: ApplyNest): Result {
  const doc = loosenPatterns(before, cmd.moves);
  if (typeof doc === 'string') return { ok: false, error: doc };
  const err = checkSheets(cmd.sheets);
  if (err) return { ok: false, error: err };
  if (cmd.moves.length === 0) return { ok: false, error: 'No parts' };
  const moved = new Set<string>();
  for (const mv of cmd.moves) {
    if (!rigid(mv.m)) return { ok: false, error: 'Parts can only be turned and moved' };
    for (const id of mv.ids) {
      const c = doc.sketch.curves[id];
      if (!c) return { ok: false, error: 'A part is gone from the sketch' };
      const layer = findLayer(doc, c.layerId);
      if (layer?.locked) return { ok: false, error: `${layer.name} is locked` };
      if (mv.copy) continue;
      if (moved.has(id)) return { ok: false, error: 'Two parts share a line' };
      moved.add(id);
    }
  }

  let next = doc.nextId;
  const points: Record<string, SketchPoint> = { ...doc.sketch.points };
  const curves: Record<string, SketchCurve> = { ...doc.sketch.curves };
  const old = doc.sketch;
  // Points also used by something outside the part (parts drawn corner to
  // corner, or snapped to the sheet's outline) come apart.
  const usedBy = new Map<string, string[]>();
  for (const c of Object.values(old.curves)) for (const p of new Set(curvePointIds(c))) usedBy.set(p, [...(usedBy.get(p) ?? []), c.id]);

  const redraw = (c: SketchCurve, id: string, at: (p: string) => string): SketchCurve => {
    switch (c.kind) {
      case 'line':
        return { ...c, id, a: at(c.a), b: at(c.b) };
      case 'arc':
        return { ...c, id, center: at(c.center), start: at(c.start), end: at(c.end) };
      case 'circle':
        return { ...c, id, center: at(c.center) };
      case 'bezier':
        return { ...c, id, a: at(c.a), c1: at(c.c1), c2: at(c.c2), b: at(c.b) };
    }
  };
  /** Original curve to its copy, one map per copy. */
  const copies: Map<string, string>[] = [];
  const movedRefs = new Set<string>();
  const quarter = new Set<string>();
  let { fillets, constraints } = doc;
  for (const mv of cmd.moves) {
    const own = new Set(mv.ids);
    const map = new Map<string, string>();
    const at = (id: string): string => {
      const had = map.get(id);
      if (had) return had;
      const p = old.points[id]!;
      const [x, y]: Vec = apply(mv.m, [p.x, p.y]);
      const stays = mv.copy || usedBy.get(id)!.some((c) => !own.has(c));
      const to = stays ? `P${next++}` : id;
      points[to] = { id: to, x, y };
      map.set(id, to);
      return to;
    };
    const names = new Map<string, string>();
    for (const id of mv.ids) {
      const to = mv.copy ? `C${next++}` : id;
      curves[to] = redraw(old.curves[id]!, to, at);
      names.set(id, to);
    }
    // Rounded corners go along, also to a copy.
    const newPoints = [...map].filter(([from, to]) => from !== to);
    if (newPoints.length) fillets = fillets.map((f) => ({ ...f, points: [...f.points, ...newPoints.flatMap(([from, to]) => (f.points.includes(from) ? [to] : []))] }));
    if (mv.copy) {
      for (const [id, c] of finishedSketch(doc).corners) if (c.joins.every((j) => own.has(j))) names.set(id, id.replace(c.pointId, map.get(c.pointId)!));
      copies.push(names);
      continue;
    }
    const inPart = (r: string) => own.has(r) || map.has(r);
    constraints = Object.fromEntries(Object.values(constraints).map((c): [string, Constraint] => [c.id, newPoints.length && c.refs.every(inPart) ? { ...c, refs: c.refs.map((r) => map.get(r) ?? r) } : c]));
    for (const id of [...own, ...map.values()]) {
      movedRefs.add(id);
      if (Math.abs(mv.m[0]) < 1e-9) quarter.add(id);
    }
  }
  // A shared point nobody stayed on is no longer used.
  const used = new Set(Object.values(curves).flatMap(curvePointIds));
  for (const id of Object.keys(points)) if (!used.has(id)) delete points[id];

  let patterns = doc.patterns;
  for (const mv of cmd.moves) {
    if (mv.copy || patterns.length === 0) continue;
    const r = carryPatterns(doc, patterns, mv.ids, mv.m, points);
    if (typeof r === 'string') return { ok: false, error: r };
    patterns = r;
  }

  // A shape's key is its curve ids in order; null when the shape isn't (all) in this copy.
  const rename = (key: string, names: ReadonlyMap<string, string>): string | null => {
    return mapKey(key, (id) => names.get(id));
  };
  const steps = doc.steps.map((s) => {
    const added: Profile[] = [];
    for (const names of copies)
      for (const p of s.profiles) {
        const key = rename(p.key, names);
        if (key === null) continue;
        if (p.kind === 'shape') added.push({ kind: 'shape', key });
        else added.push({ kind: 'area', key, holes: p.holes.map((h) => rename(h, names)).filter((h) => h !== null) });
      }
    return added.length ? { ...s, profiles: [...s.profiles, ...added] } : s;
  });

  const keys = new Set<string>();
  const toolpaths: Toolpath[] = [];
  for (const t of doc.toolpaths) {
    if (t.shapes) {
      const added = copies.flatMap((names) => t.shapes!.map((k) => rename(k, names)).filter((k) => k !== null));
      toolpaths.push(added.length ? { ...t, shapes: [...t.shapes, ...added] } : t);
      continue;
    }
    const key = cmd.rekey?.[t.id] ?? t.key;
    if (keys.has(key)) continue;
    keys.add(key);
    toolpaths.push(key === t.key ? t : { ...t, key });
  }

  let stock = doc.stock;
  if (stock?.size.kind === 'side') return { ok: false, error: 'Parts can’t be nested on a side setup' };
  if (stock?.size.kind === 'inlay') return { ok: false, error: 'Parts can’t be nested on a plug' };
  if (stock) {
    const z = stock.size;
    // Stock sized from a shape that isn't a part (the sheet, drawn) keeps following it, if that is still the size.
    const follows = z.kind === 'shape' && z.margin === 0 && !keyCurves(z.key).some((id) => moved.has(id)) && sameBox(old, z.key, cmd.sheets.box);
    if (!follows) stock = { ...stock, size: { kind: 'box', ...cmd.sheets.box } };
    // A zero picked on a part stays where it is on the sheet.
    const xy = stock.xyZero;
    if (xy.kind === 'point') {
      const was = old.points[xy.pointId];
      const now = points[xy.pointId];
      if (was && (!now || now.x !== was.x || now.y !== was.y)) stock = { ...stock, xyZero: { kind: 'xy', x: was.x, y: was.y } };
    }
  }
  // Other stock whose zero was on a part taken from it keeps the zero where it was.
  const others = changeSetups(doc, {
    // A copy of a part has its inlays too.
    inlays: (shapes) => {
      const added = copies.flatMap((names) => shapes.map((k) => rename(k, names)).filter((k) => k !== null));
      return added.length ? [...shapes, ...added] : shapes;
    },
    stock: (s) => {
      if (s.xyZero.kind !== 'point') return s;
      const was = old.points[s.xyZero.pointId];
      const now = points[s.xyZero.pointId];
      return was && (!now || now.x !== was.x || now.y !== was.y) ? { ...s, xyZero: { kind: 'xy', x: was.x, y: was.y } } : s;
    },
  });
  const ends = new Map<string, number>();
  for (const c of Object.values(curves)) for (const p of curveEnds(c) ?? []) ends.set(p, (ends.get(p) ?? 0) + 1);
  fillets = fillets.map((f) => ({ ...f, points: f.points.filter((p) => ends.get(p) === 2 || (points[p] && usedBy.get(p)?.length !== 2)) })).filter((f) => f.points.length > 0);
  const ruled = rulesAfterMove({ ...others, sketch: { points, curves }, constraints, fillets }, movedRefs, quarter);
  return { ok: true, doc: { ...ruled, steps, stock, sheets: cmd.sheets, toolpaths, patterns, nextId: next } };
}

/** Do the straight lines of a shape have this box? */
function sameBox(sketch: BilldDocument['sketch'], key: string, b: Sheets['box']): boolean {
  const pts = key.split(',').flatMap((id) => {
    const c = sketch.curves[id];
    return c?.kind === 'line' ? [sketch.points[c.a]!, sketch.points[c.b]!] : [];
  });
  if (pts.length === 0) return false;
  const near = (a: number, c: number) => Math.abs(a - c) < 1e-6;
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return near(Math.min(...xs), b.minX) && near(Math.max(...xs), b.maxX) && near(Math.min(...ys), b.minY) && near(Math.max(...ys), b.maxY);
}
