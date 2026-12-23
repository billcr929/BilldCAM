// Patterns: shapes repeated in rows and columns or around a centre, which stay
// editable. A pattern keeps its original curves and its numbers; the copies are
// ordinary sketch curves, made again after every command (repeatPatterns), so
// everything that reads the sketch works on them unchanged.
//
// A copy's id is its original's id with "~pattern.place" added: C4~A9.2 is C4
// at place 2 of pattern A9. A place keeps its id when the counts change, so
// whatever uses a copy keeps it. Copies can't be edited by themselves: edit the
// original or the pattern, or separate them.
//
// Steps and toolpaths that use an original cover its copies too (`cuts`), so a
// row of pockets stays a row of pockets when the count changes.

import { rotateAbout, transformCurves, translate, apply, movePoints, type Affine, type MovePoints, type TransformCurves } from './editCommands';
import type { Box, Vec } from './geometry';
import { finishedSketch } from './fillets';
import {
  curveEnds,
  curvePointIds,
  findLayer,
  type BilldDocument,
  type Exprs,
  type Pattern,
  type PatternLayout,
  type Profile,
  type Sketch,
  type SketchCurve,
  type SketchPoint,
  type Toolpath,
} from './model';
import type { NodeCommand } from './nodeCommands';
import { loopTable } from './areas';
import { pointsBox } from './intersect';
import { keyCurves, mapKey } from './keys';
import { changeSetups, mapSame } from './setups';
import { trimCurve, type TrimCurve } from './trim';
import { deleteCurves, pruneOrphans, type DeleteCurves } from './sketchCommands';
import { boundsOf, resolveCurve } from './sketchQuery';

/** Numbers typed for a pattern. A count that came from an equation may have a fraction; it is rounded down. */
export type PatternCommand =
  | { readonly type: 'addPattern'; readonly ids: readonly string[]; readonly layout: PatternLayout; readonly cuts?: boolean; readonly exprs?: Exprs }
  | {
      readonly type: 'updatePattern';
      readonly id: string;
      readonly layout?: PatternLayout;
      /** With `layout`: every equation the pattern keeps. */
      readonly exprs?: Exprs;
      readonly cuts?: boolean;
      readonly skip?: readonly string[];
    }
  | { readonly type: 'renamePattern'; readonly id: string; readonly name: string }
  /** `keep` leaves the copies as ordinary shapes. */
  | { readonly type: 'deletePattern'; readonly id: string; readonly keep: boolean };

type Result = { ok: true; doc: BilldDocument } | { ok: false; error: string };

export const MAX_COPIES = 1000;
const MAX_CURVES = 20000;
/** Points this close (mm) are the same point, so copies that touch join up. */
const JOIN = 1e-7;

/** The pattern and place a copy belongs to; null for a curve or point that isn't a copy. */
export function copyOf(id: string): { pattern: string; place: string } | null {
  // Straight runs beside a dog bone's arc end in :a or :b.
  const m = /~(A\d+)\.([\d.]+)(?::[ab])?$/.exec(id);
  return m ? { pattern: m[1]!, place: m[2]! } : null;
}

export const patternOf = (doc: BilldDocument, id: string): Pattern | undefined => {
  const c = copyOf(id);
  return c ? doc.patterns.find((p) => p.id === c.pattern) : undefined;
};

/** The drawn curve or point a copy comes from; an id that isn't a copy is its own. */
export function originalOf(doc: BilldDocument, id: string): string {
  while (patternOf(doc, id)) id = id.replace(/~A\d+\.[\d.]+(?=(?::[ab])?$)/, '');
  return id;
}

/** The id a curve or point has at a place of a pattern. */
const copyId = (id: string, suffix: string): string => id.replace(/(:[ab])?$/, (end) => suffix + end);

/** The pattern that makes this curve, or repeats it. */
export function patternWith(doc: BilldDocument, curveId: string): Pattern | undefined {
  return patternOf(doc, curveId) ?? doc.patterns.find((p) => p.sources.includes(curveId));
}

/** Whole numbers a layout holds. */
export const COUNT_BOXES: ReadonlySet<string> = new Set(['cols', 'rows', 'count']);

export function checkLayout(l: PatternLayout): string | null {
  const whole = (v: number, what: string) => (Number.isInteger(v) && v >= 1 ? null : `${what} must be a whole number, 1 or more`);
  const nums = Object.values(l).filter((v) => typeof v === 'number') as number[];
  if (!nums.every(Number.isFinite)) return 'Not a number';
  if (l.kind === 'grid') {
    const err = whole(l.cols, 'Columns') ?? whole(l.rows, 'Rows');
    if (err) return err;
    if (l.cols > 1 && Math.abs(l.dx) < 1e-4) return 'Column spacing can’t be zero';
    if (l.rows > 1 && Math.abs(l.dy) < 1e-4) return 'Row spacing can’t be zero';
    if (l.cols * l.rows > MAX_COPIES) return `A pattern can have up to ${MAX_COPIES} shapes`;
    return null;
  }
  if (l.kind !== 'circle') return 'Unknown pattern';
  const err = whole(l.count, 'Count');
  if (err) return err;
  if (l.count > MAX_COPIES) return `A pattern can have up to ${MAX_COPIES} shapes`;
  if (Math.abs(l.sweep) < 1e-6 || Math.abs(l.sweep) > 360) return 'Angle must be up to 360°, and not zero';
  return null;
}

/** Rounds counts from equations down, so a row never runs past the length it was worked out from. */
export function wholeCounts(l: PatternLayout, exprs: Exprs | undefined): PatternLayout {
  const out: Record<string, unknown> = { ...l };
  for (const k of COUNT_BOXES) if (exprs?.[k] !== undefined && typeof out[k] === 'number') out[k] = Math.floor((out[k] as number) + 1e-6);
  return out as unknown as PatternLayout;
}

/** Every place besides the original's, in order, including removed ones. */
function places(l: PatternLayout): string[] {
  const out: string[] = [];
  if (l.kind === 'circle') for (let k = 1; k < l.count; k++) out.push(String(k));
  else for (let r = 0; r < l.rows; r++) for (let c = 0; c < l.cols; c++) if (r || c) out.push(`${c}.${r}`);
  return out;
}

/** Places that have a copy. */
export function livePlaces(p: Pattern): string[] {
  const skip = new Set(p.skip);
  return places(p.layout).filter((x) => !skip.has(x));
}

/** How the original moves to get to a place. `middle` is the middle of the original. */
function placeMove(l: PatternLayout, place: string, middle: Vec): Affine {
  const n = place.split('.').map(Number);
  if (l.kind === 'grid') {
    const [x, y] = apply(rotateAbout([0, 0], l.angle), [n[0]! * l.dx, n[1]! * l.dy]);
    return translate(x, y);
  }
  const step = Math.abs(l.sweep) >= 360 - 1e-9 ? l.sweep / l.count : l.sweep / (l.count - 1);
  const m = rotateAbout([l.x, l.y], step * n[0]!);
  if (l.turn) return m;
  const to = apply(m, middle);
  return translate(to[0] - middle[0], to[1] - middle[1]);
}

/** Ids of the curves a pattern repeats: its originals, and all of any pattern inside it. */
export function sourceIds(doc: BilldDocument, p: Pattern): string[] {
  const inner = new Set(p.of);
  const out = p.sources.filter((id) => doc.sketch.curves[id]);
  if (inner.size) for (const id of Object.keys(doc.sketch.curves)) if (inner.has(copyOf(id)?.pattern ?? '')) out.push(id);
  return out;
}

const copyIds = (doc: BilldDocument, p: Pattern) => Object.keys(doc.sketch.curves).filter((id) => copyOf(id)?.pattern === p.id);

/** The sketch as drawn, without copies. Points of copies that other curves are joined to stay. */
function withoutCopies(doc: BilldDocument, of: ReadonlySet<string> = new Set(doc.patterns.map((p) => p.id))): Sketch {
  const curves: Record<string, SketchCurve> = {};
  for (const c of Object.values(doc.sketch.curves)) if (!of.has(copyOf(c.id)?.pattern ?? '')) curves[c.id] = c;
  return pruneOrphans({ points: doc.sketch.points, curves });
}

/** The document without its copies, for work on what was drawn. Rounded corners name only drawn corners too. */
export function drawnOnly(doc: BilldDocument): BilldDocument {
  if (doc.patterns.length === 0) return doc;
  const own = (id: string) => !patternOf(doc, id);
  const fillets = doc.fillets.every((f) => f.points.every(own)) ? doc.fillets : doc.fillets.map((f) => ({ ...f, points: f.points.filter(own) })).filter((f) => f.points.length > 0);
  return { ...doc, sketch: withoutCopies(doc), fillets };
}

function copyCurve(c: SketchCurve, id: string, pt: (id: string) => string): SketchCurve {
  switch (c.kind) {
    case 'line':
      return { ...c, id, a: pt(c.a), b: pt(c.b) };
    case 'arc':
      return { ...c, id, center: pt(c.center), start: pt(c.start), end: pt(c.end) };
    case 'circle':
      return { ...c, id, center: pt(c.center) };
    case 'bezier':
      return { ...c, id, a: pt(c.a), c1: pt(c.c1), c2: pt(c.c2), b: pt(c.b) };
  }
}

/** Finds points by where they are. */
class PointIndex {
  private cells = new Map<string, SketchPoint[]>();
  private static cell = (v: number) => Math.round(v / 0.01);
  add(p: SketchPoint) {
    const k = `${PointIndex.cell(p.x)},${PointIndex.cell(p.y)}`;
    const list = this.cells.get(k);
    if (list) list.push(p);
    else this.cells.set(k, [p]);
  }
  /** Points at (x, y), looking in the neighbouring cells when it is near their edge. */
  at(x: number, y: number): SketchPoint[] {
    const out: SketchPoint[] = [];
    for (const cx of new Set([PointIndex.cell(x - JOIN), PointIndex.cell(x + JOIN)]))
      for (const cy of new Set([PointIndex.cell(y - JOIN), PointIndex.cell(y + JOIN)]))
        for (const p of this.cells.get(`${cx},${cy}`) ?? []) if (Math.hypot(p.x - x, p.y - y) <= JOIN) out.push(p);
    return out;
  }
}

/** Makes every copy again from its original, or says why it can't. */
export function repeatPatterns(doc: BilldDocument): BilldDocument | string {
  if (doc.patterns.length === 0) return doc;
  const live = new Set(doc.patterns.map((p) => p.id));
  const drawn = withoutCopies(doc, live);
  const points: Record<string, SketchPoint> = { ...drawn.points };
  const curves: Record<string, SketchCurve> = { ...drawn.curves };
  const index = new PointIndex();
  // Points of copies that something was drawn from: they move with the copy.
  const joined = new Set<string>();
  for (const p of Object.values(points)) {
    if (live.has(copyOf(p.id)?.pattern ?? '')) joined.add(p.id);
    else index.add(p);
  }
  // Corners that are rounded, and those of the copies, by fillet.
  const rounded = new Map<string, string>();
  for (const f of doc.fillets) for (const id of f.points) if (!live.has(copyOf(id)?.pattern ?? '')) rounded.set(id, f.id);
  const patterns: Pattern[] = [];
  const made = new Map<string, string[]>();
  let total = 0;

  for (const p of doc.patterns) {
    const sources = p.sources.filter((id) => curves[id]);
    const of = p.of.filter((id) => made.has(id));
    // With its originals gone there is nothing to repeat.
    if (sources.length === 0) continue;
    let layout = p.layout;
    let exprs = p.exprs;
    if (layout.kind === 'circle' && layout.pointId !== undefined) {
      const at = points[layout.pointId];
      const { pointId, ...rest } = layout;
      if (!at) layout = rest;
      else if (at.x !== layout.x || at.y !== layout.y) layout = { ...rest, pointId, x: at.x, y: at.y };
    }
    const next: Pattern = { ...p, sources, of, layout, ...(exprs ? { exprs } : {}) };
    const from = [...sources, ...of.flatMap((id) => made.get(id)!)].map((id) => curves[id]!);
    const pointIds = [...new Set(from.flatMap(curvePointIds))];
    const own = new Set(pointIds);
    const b = boundsOf(from.map((c) => resolveCurve({ points, curves }, c)))!;
    const middle: Vec = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
    const mine: string[] = [];
    const corners = pointIds.filter((id) => rounded.has(id) && from.filter((c) => curveEnds(c)?.includes(id)).length === 2);
    const todo = livePlaces(next);
    total += todo.length * from.length;
    if (total > MAX_CURVES) return `${p.name}: too many copies (${total.toLocaleString('en-US')} lines and curves)`;
    for (const place of todo) {
      const m = placeMove(layout, place, middle);
      const suffix = `~${p.id}.${place}`;
      const map = new Map<string, string>();
      const taken = new Set<string>();
      const fresh: SketchPoint[] = [];
      for (const pid of pointIds) {
        const s = points[pid]!;
        const [x, y] = apply(m, [s.x, s.y]);
        const id = pid + suffix;
        const same = joined.has(id) ? undefined : index.at(x, y).find((q) => !taken.has(q.id));
        const to = same ?? { id, x, y };
        if (!same) {
          points[id] = to;
          fresh.push(to);
        }
        map.set(pid, to.id);
        taken.add(to.id);
      }
      if ([...map.values()].every((id) => own.has(id))) return `${p.name}: a copy lands on the original`;
      // Two ends that meet without being joined in the original stay that way in the copy.
      for (const q of fresh) index.add(q);
      // A corner another line meets is no longer one that can be rounded.
      for (const id of corners) if (fresh.some((q) => q.id === id + suffix) && !joined.has(id + suffix)) rounded.set(id + suffix, rounded.get(id)!);
      for (const c of from) {
        const id = c.id + suffix;
        curves[id] = copyCurve(c, id, (x) => map.get(x)!);
        mine.push(id);
      }
    }
    made.set(p.id, mine);
    patterns.push(next);
  }
  const fillets = doc.fillets.map((f) => ({ ...f, points: [...rounded].flatMap(([id, of]) => (of === f.id && points[id] ? [id] : [])) })).filter((f) => f.points.length > 0);
  return { ...doc, sketch: pruneOrphans({ points, curves }), patterns, fillets };
}

// ---- Steps and toolpaths follow the pattern ----


/**
 * Picks widened to the copies of what was picked. An outline that a pattern
 * repeats brings its copies; a hole in an area that isn't repeated itself
 * brings the copies of the hole.
 */
export function withCopies(doc: BilldDocument, profiles: readonly Profile[]): readonly Profile[] {
  let list = profiles;
  for (const p of doc.patterns) {
    if (!p.cuts) continue;
    const from = new Set(sourceIds(doc, p));
    // A rounded corner between two of its curves is repeated with them.
    for (const [id, c] of finishedSketch(doc).corners) if (c.joins.every((j) => from.has(j))) from.add(id);
    const inside = (key: string) => keyCurves(key).every((id) => from.has(id));
    const at = (key: string, place: string) => mapKey(key, (id) => copyId(id, `~${p.id}.${place}`))!;
    const spots = livePlaces(p);
    list = list.flatMap((pr): Profile[] => {
      if (inside(pr.key)) {
        const copies = spots.map((s): Profile =>
          pr.kind === 'shape' ? { kind: 'shape', key: at(pr.key, s) } : { kind: 'area', key: at(pr.key, s), holes: pr.holes.map((h) => (inside(h) ? at(h, s) : h)) },
        );
        return [pr, ...copies];
      }
      if (pr.kind === 'shape' || !pr.holes.some(inside)) return [pr];
      return [{ ...pr, holes: [...new Set(pr.holes.flatMap((h) => (inside(h) ? [h, ...spots.map((s) => at(h, s))] : [h])))] }];
    });
  }
  if (list === profiles) return profiles;
  const seen = new Set<string>();
  return list.filter((x) => {
    const id = profileId(x);
    return !seen.has(id) && !!seen.add(id);
  });
}

const profileId = (p: Profile) => (p.kind === 'shape' ? `s${p.key}` : `a${p.key}|${[...p.holes].sort().join('|')}`);

/** The same for shapes picked by key. */
export function keysWithCopies(doc: BilldDocument, keys: readonly string[]): string[] {
  return withCopies(doc, keys.map((key) => ({ kind: 'shape', key }))).map((p) => p.key);
}

/** Whether a step's picks are repeated by a pattern. */
export const isRepeated = (doc: BilldDocument, profiles: readonly Profile[]) => withCopies(doc, profiles).length > profiles.length;

/**
 * Picks without the copies their originals already bring. Picking a whole row
 * then means "the row", and it can get shorter without a pick going missing.
 */
function withoutImplied(doc: BilldDocument, profiles: readonly Profile[]): readonly Profile[] {
  const isCopy = (key: string) => keyCurves(key).some((id) => patternOf(doc, id));
  const slimHoles = profiles.map((p): Profile => {
    if (p.kind === 'shape' || !p.holes.some(isCopy)) return p;
    const implied = new Set(keysWithCopies(doc, p.holes.filter((h) => !isCopy(h))));
    const holes = p.holes.filter((h) => !isCopy(h) || !implied.has(h));
    return holes.length === p.holes.length ? p : { ...p, holes };
  });
  if (!profiles.some((p) => isCopy(p.key))) return slimHoles.every((p, i) => p === profiles[i]) ? profiles : slimHoles;
  // Compare whole areas, before their holes are slimmed.
  const implied = new Set(withCopies(doc, profiles.filter((p) => !isCopy(p.key))).map(profileId));
  const kept = slimHoles.filter((_, i) => !isCopy(profiles[i]!.key) || !implied.has(profileId(profiles[i]!)));
  return kept.length === profiles.length && kept.every((p, i) => p === profiles[i]) ? profiles : kept;
}

export function slimPicks(doc: BilldDocument): BilldDocument {
  if (doc.patterns.length === 0) return doc;
  const steps = doc.steps.map((s) => {
    const profiles = withoutImplied(doc, s.profiles);
    return profiles === s.profiles ? s : { ...s, profiles };
  });
  const slimKeys = (keys: readonly string[]): readonly string[] => {
    const left = withoutImplied(doc, keys.map((key) => ({ kind: 'shape', key })));
    return left.length === keys.length ? keys : left.map((p) => p.key);
  };
  const slim = (t: Toolpath): Toolpath => {
    if (!t.shapes) return t;
    const shapes = slimKeys(t.shapes);
    return shapes === t.shapes ? t : { ...t, shapes };
  };
  const next = steps.every((s, i) => s === doc.steps[i]) ? doc : { ...doc, steps };
  return changeSetups(next, { toolpaths: (list) => mapSame(list, slim), inlays: slimKeys });
}

// ---- Commands ----

function lockedLayer(doc: BilldDocument, ids: Iterable<string>): string | null {
  for (const id of ids) {
    const l = findLayer(doc, doc.sketch.curves[id]?.layerId ?? '');
    if (l?.locked) return `${l.name} is locked`;
  }
  return null;
}

/** What a new pattern of these curves repeats, or why it can't. */
function splitSources(doc: BilldDocument, ids: readonly string[]): { sources: string[]; of: string[] } | string {
  const picked = new Set(ids);
  if (picked.size === 0) return 'No shapes selected';
  if (ids.some((id) => !doc.sketch.curves[id])) return 'A shape is gone; pick again';
  const sources: string[] = [];
  const of: string[] = [];
  for (const id of picked) {
    const p = patternOf(doc, id);
    if (!p) sources.push(id);
    else if (!of.includes(p.id)) {
      if (![...copyIds(doc, p), ...sourceIds(doc, p)].every((x) => picked.has(x))) return `Select all of ${p.name}, or only its original`;
      of.push(p.id);
    }
  }
  return { sources, of };
}

const tidyExprs = (exprs: Exprs | undefined): { exprs?: Exprs } => (exprs && Object.keys(exprs).length ? { exprs } : {});

/** Places that follow a sketch point have no X and Y equations; a pattern can't be centred on its own copies. */
function tidyLayout(doc: BilldDocument, id: string, l: PatternLayout, exprs: Exprs | undefined): { layout: PatternLayout; exprs?: Exprs } | string {
  let layout = wholeCounts(l, exprs);
  const err = checkLayout(layout);
  if (err) return err;
  const keep = Object.entries(exprs ?? {}).filter(([k]) => k in layout);
  if (layout.kind === 'circle' && layout.pointId !== undefined) {
    const { pointId, ...rest } = layout;
    const owner = patternOf(doc, pointId);
    const at = doc.sketch.points[pointId];
    const own = doc.patterns.findIndex((p) => p.id === id);
    if (!at || (owner && own >= 0 && doc.patterns.indexOf(owner) >= own)) layout = rest;
    else return { layout: { ...layout, x: at.x, y: at.y }, ...tidyExprs(Object.fromEntries(keep.filter(([k]) => k !== 'x' && k !== 'y'))) };
  }
  return { layout, ...tidyExprs(Object.fromEntries(keep)) };
}

export function applyPatternCommand(doc: BilldDocument, cmd: PatternCommand): Result {
  const fail = (error: string): Result => ({ ok: false, error });
  if (cmd.type === 'addPattern') {
    const s = splitSources(doc, cmd.ids);
    if (typeof s === 'string') return fail(s);
    const locked = lockedLayer(doc, cmd.ids);
    if (locked) return fail(locked);
    const id = `A${doc.nextId}`;
    const t = tidyLayout(doc, id, cmd.layout, cmd.exprs);
    if (typeof t === 'string') return fail(t);
    let n = 1;
    while (doc.patterns.some((p) => p.name === `Pattern${n}`)) n++;
    const p: Pattern = { id, name: `Pattern${n}`, ...s, ...t, cuts: cmd.cuts ?? true, skip: [] };
    return { ok: true, doc: { ...doc, patterns: [...doc.patterns, p], nextId: doc.nextId + 1 } };
  }

  const p = doc.patterns.find((x) => x.id === cmd.id);
  if (!p) return fail('That pattern is gone');
  const replace = (next: Pattern): Result => ({ ok: true, doc: { ...doc, patterns: doc.patterns.map((x) => (x === p ? next : x)) } });
  if (cmd.type === 'renamePattern') {
    const name = cmd.name.trim();
    if (!name) return fail('Name is empty');
    if (doc.patterns.some((x) => x !== p && x.name === name)) return fail(`${name} is already used`);
    return replace({ ...p, name });
  }
  const locked = lockedLayer(doc, sourceIds(doc, p));
  if (locked) return fail(locked);
  if (cmd.type === 'updatePattern') {
    let next: Pattern = p;
    if (cmd.layout) {
      const t = tidyLayout(doc, p.id, cmd.layout, cmd.exprs);
      if (typeof t === 'string') return fail(t);
      const { exprs: _old, ...rest } = p;
      next = { ...rest, ...t };
      // Removed places belong to one kind of layout.
      if (cmd.layout.kind !== p.layout.kind) next = { ...next, skip: [] };
    }
    if (cmd.cuts !== undefined) next = { ...next, cuts: cmd.cuts };
    if (cmd.skip) next = { ...next, skip: cmd.skip };
    return replace(next);
  }

  const patterns = doc.patterns.filter((x) => x !== p);
  if (!cmd.keep) {
    const gone = { ...doc, sketch: withoutCopies(doc, new Set([p.id])) };
    return { ok: true, doc: { ...gone, patterns: patterns.map((x) => (x.of.includes(p.id) ? { ...x, of: x.of.filter((o) => o !== p.id) } : x)) } };
  }
  // The copies become shapes of their own: what covered them through the pattern now names them.
  const copies = copyIds(doc, p);
  const only = { ...doc, patterns: [p] };
  const next = {
    ...doc,
    patterns: patterns.map((x) => (x.of.includes(p.id) ? { ...x, of: x.of.filter((o) => o !== p.id), sources: [...x.sources, ...copies] } : x)),
    steps: doc.steps.map((s) => ({ ...s, profiles: withCopies(only, s.profiles) })),
  };
  // A toolpath takes the copies on its own stock; those on other stock were never its to cut.
  const shapes = (t: Toolpath, on: Box | null) => (t.shapes ? { ...t, shapes: keysWithCopies(only, t.shapes).filter((k) => t.shapes!.includes(k) || !on || isOn(doc, k, on)) } : t);
  return { ok: true, doc: changeSetups(next, { toolpaths: (list, on) => list.map((t) => shapes(t, on)), inlays: (keys) => keysWithCopies(only, keys) }) };
}

/** Is the middle of a shape within a box? */
function isOn(doc: BilldDocument, key: string, b: Box): boolean {
  const l = loopTable(doc).get(key);
  if (!l) return false;
  const at = pointsBox(l.polygon);
  const [x, y] = [(at.minX + at.maxX) / 2, (at.minY + at.maxY) / 2];
  return x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY;
}

/** Whether the selection holds a pattern's originals, and all of its copies too. */
function held(doc: BilldDocument, p: Pattern, ids: ReadonlySet<string>): 'whole' | 'original' | null {
  if (!sourceIds(doc, p).every((id) => ids.has(id))) return null;
  return copyIds(doc, p).every((id) => ids.has(id)) ? 'whole' : 'original';
}

const plain = (v: number) => String(+v.toFixed(9));
const close = (a: number, b: number) => Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(a));

/** A pattern moved, turned, scaled or flipped as a whole. Its equations keep working, with the change added on. */
function moveLayout(p: Pattern, m: Affine, movedPoints: ReadonlySet<string>): Pattern | string {
  const exprs: Record<string, string> = { ...p.exprs };
  const times = (k: string, by: number) => {
    if (exprs[k] !== undefined && !close(by, 1)) exprs[k] = close(by, -1) ? `-(${exprs[k]})` : `(${exprs[k]}) * ${plain(by)}`;
  };
  const plus = (k: string, by: number, unit = '') => {
    if (exprs[k] !== undefined && Math.abs(by) > 1e-9) exprs[k] = `${exprs[k]} ${by < 0 ? '-' : '+'} ${plain(Math.abs(by))}${unit}`;
  };
  const l = p.layout;
  if (l.kind === 'circle') {
    const [x, y] = apply(m, [l.x, l.y]);
    const flip = m[0] * m[3] - m[1] * m[2] < 0;
    if (flip) times('sweep', -1);
    plus('x', x - l.x, 'mm');
    plus('y', y - l.y, 'mm');
    const { pointId, ...rest } = l;
    // The centre stays tied to its point only when that point moved along.
    const tied = pointId !== undefined && movedPoints.has(pointId) ? { pointId } : {};
    return { ...p, layout: { ...rest, ...tied, x, y, sweep: flip ? -l.sweep : l.sweep }, ...tidyExprs(exprs) };
  }
  const turn = (v: Vec): Vec => [m[0] * v[0] + m[1] * v[1], m[2] * v[0] + m[3] * v[1]];
  const spin = rotateAbout([0, 0], l.angle);
  const u = turn(apply(spin, [1, 0]));
  const v = turn(apply(spin, [0, 1]));
  const kx = Math.hypot(...u);
  const across: Vec = [u[0] / kx, u[1] / kx];
  if (Math.abs(v[0] * across[0] + v[1] * across[1]) > 1e-9 * Math.max(1, Math.hypot(...v))) return `${p.name} can’t be stretched at an angle`;
  const ky = v[1] * across[0] - v[0] * across[1];
  const by = close(across[0], Math.cos((l.angle * Math.PI) / 180)) && close(across[1], Math.sin((l.angle * Math.PI) / 180)) ? 0 : (Math.atan2(across[1], across[0]) * 180) / Math.PI - l.angle;
  times('dx', kx);
  times('dy', ky);
  plus('angle', by);
  return { ...p, layout: { ...l, dx: l.dx * kx, dy: l.dy * ky, angle: +(l.angle + by).toFixed(9) }, ...tidyExprs(exprs) };
}

/**
 * Patterns when parts are nested. Copies sit where their pattern puts them, so
 * a pattern whose shapes end up in different places becomes ordinary shapes
 * first. One that stays inside a single part moves with it and stays editable.
 */
export function loosenPatterns(doc: BilldDocument, moves: readonly { readonly ids: readonly string[]; readonly copy: boolean }[]): BilldDocument | string {
  let next = doc;
  for (;;) {
    const torn = next.patterns.find((p) => {
      const all = [...sourceIds(next, p), ...copyIds(next, p)];
      const at = moves.filter((mv) => mv.ids.some((id) => all.includes(id)));
      return at.length > 0 && !(at.length === 1 && !at[0]!.copy && all.every((id) => at[0]!.ids.includes(id)));
    });
    if (!torn) return next;
    const r = applyPatternCommand(next, { type: 'deletePattern', id: torn.id, keep: true });
    if (!r.ok) return r.error;
    next = r.doc;
  }
}

/** The patterns whose shapes are among `ids`, moved along with them. `points` are the sketch's points after the move. */
export function carryPatterns(doc: BilldDocument, patterns: readonly Pattern[], ids: readonly string[], m: Affine, points: Sketch['points']): readonly Pattern[] | string {
  const own = new Set(ids);
  const out: Pattern[] = [];
  for (const p of patterns) {
    if (!p.sources.some((id) => own.has(id)) && !copyIds(doc, p).some((id) => own.has(id))) {
      out.push(p);
      continue;
    }
    const centre = p.layout.kind === 'circle' ? p.layout.pointId : undefined;
    const was = centre === undefined ? undefined : doc.sketch.points[centre];
    const now = centre === undefined ? undefined : points[centre];
    const to = was && apply(m, [was.x, was.y]);
    const along = to && now && Math.hypot(now.x - to[0], now.y - to[1]) < JOIN;
    const next = moveLayout(p, m, new Set(along ? [centre!] : []));
    if (typeof next === 'string') return next;
    out.push(next);
  }
  return out;
}

/**
 * Edits that touch copies. Copies follow their original, so they are left out
 * of the edit; a pattern picked whole moves as a whole, and a copy picked
 * without its original is refused. Deleting a copy leaves its place empty.
 */
export function editAroundPatterns(doc: BilldDocument, cmd: TransformCurves | MovePoints | DeleteCurves): Result {
  const base = { ...doc, sketch: withoutCopies(doc) };
  if (cmd.type === 'movePoints') {
    for (const mv of cmd.moves) {
      const p = patternOf(doc, mv.id);
      if (p) return { ok: false, error: `Part of ${p.name}; edit the original` };
    }
    return movePoints(base, cmd);
  }

  const ids = new Set(cmd.ids);
  const own = cmd.ids.filter((id) => !patternOf(doc, id));
  if (cmd.type === 'deleteCurves') {
    const locked = lockedLayer(doc, cmd.ids);
    if (locked) return { ok: false, error: locked };
    let patterns = doc.patterns;
    for (const p of doc.patterns) {
      const hit = new Set([...ids].map(copyOf).flatMap((c) => (c?.pattern === p.id ? [c.place] : [])));
      if (hit.size === 0 || p.sources.every((id) => ids.has(id))) continue;
      const left = livePlaces(p).filter((x) => !hit.has(x));
      patterns = left.length ? patterns.map((x) => (x.id === p.id ? { ...x, skip: [...new Set([...x.skip, ...hit])] } : x)) : patterns.filter((x) => x.id !== p.id);
    }
    const next = { ...base, patterns: patterns.map((p) => ({ ...p, of: p.of.filter((o) => patterns.some((x) => x.id === o)) })) };
    if (own.length === 0 && patterns !== doc.patterns) return { ok: true, doc: next };
    return deleteCurves(next, { type: 'deleteCurves', ids: own });
  }

  const movedPoints = new Set(own.flatMap((id) => (doc.sketch.curves[id] ? curvePointIds(doc.sketch.curves[id]!) : [])));
  const patterns: Pattern[] = [];
  for (const p of doc.patterns) {
    const how = held(doc, p, ids);
    if (how === null && copyIds(doc, p).some((id) => ids.has(id))) return { ok: false, error: `Part of ${p.name}; edit the original` };
    if (how === null && [...movedPoints].some((id) => copyOf(id)?.pattern === p.id)) return { ok: false, error: `Joined to ${p.name}` };
    const next = how === 'whole' ? moveLayout(p, cmd.m, movedPoints) : p;
    if (typeof next === 'string') return { ok: false, error: next };
    patterns.push(next);
  }
  const r = transformCurves(base, { ...cmd, ids: own });
  return r.ok ? { ok: true, doc: { ...r.doc, patterns } } : r;
}

/**
 * Trims an original for all its copies. Lines are cut where anything on screen
 * crosses them, copies included; a copy can't be trimmed by itself.
 */
export function trimAroundPatterns(doc: BilldDocument, cmd: TrimCurve): Result {
  const p = patternOf(doc, cmd.id);
  if (p) return { ok: false, error: `Part of ${p.name}; edit the original` };
  const r = trimCurve(doc, cmd);
  if (!r.ok || doc.patterns.length === 0) return r;
  // A rounded corner belongs to the pattern that has both its sides.
  const cut = finishedSketch(doc).corners.get(cmd.id)?.joins ?? [cmd.id];
  // A line cut in two is repeated as both pieces.
  const added = Object.keys(r.doc.sketch.curves).filter((id) => !doc.sketch.curves[id]);
  if (added.length === 0) return r;
  return { ok: true, doc: { ...r.doc, patterns: r.doc.patterns.map((x) => (cut.every((id) => x.sources.includes(id)) ? { ...x, sources: [...x.sources, ...added] } : x)) } };
}

/**
 * Node edits work on the drawing without its copies, which are made again from
 * the originals after. Shapes picked together with their copies are edited
 * once; a node of a copy can't be edited by itself. Gives back what to run the
 * command on, or why it can't.
 */
export function nodesAroundPatterns(doc: BilldDocument, cmd: NodeCommand): { doc: BilldDocument; cmd: NodeCommand } | string {
  if (doc.patterns.length === 0) return { doc, cmd };
  const base = { ...doc, sketch: withoutCopies(doc) };
  const refuse = (id: string) => {
    const p = patternOf(doc, id);
    return p ? `Part of ${p.name}; edit the original` : null;
  };
  switch (cmd.type) {
    case 'closeGaps':
    case 'closeChain':
    case 'convertCurves': {
      const ids = cmd.ids.filter((id) => !patternOf(doc, id));
      if (ids.length === 0 && cmd.ids.length > 0) return refuse(cmd.ids[0]!)!;
      return { doc: base, cmd: { ...cmd, ids } };
    }
    case 'joinEnds':
      return refuse(cmd.a) ?? refuse(cmd.b) ?? { doc: base, cmd };
    case 'insertNodes': {
      const at = cmd.at.filter((x) => !patternOf(doc, x.curveId));
      if (at.length === 0 && cmd.at.length > 0) return refuse(cmd.at[0]!.curveId)!;
      return { doc: base, cmd: { ...cmd, at } };
    }
    case 'deleteNodes':
    case 'breakNodes':
    case 'shapeNodes': {
      // Select all picks the copies' nodes too; they follow.
      const ids = cmd.ids.filter((id) => !patternOf(doc, id));
      if (ids.length === 0 && cmd.ids.length > 0) return refuse(cmd.ids[0]!)!;
      return { doc: base, cmd: { ...cmd, ids } };
    }
  }
}
