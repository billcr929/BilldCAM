// The .billd job file: plain JSON, so it can be read, diffed and repaired by hand.
// Only what the user made is saved. Anything that can be worked out again
// (3D solid, toolpaths) is rebuilt on open.

import {
  LAYER_COLORS,
  curvePointIds,
  type BilldDocument,
  type Board,
  type BuildStep,
  type Constraint,
  type CornerKind,
  type Fillet,
  type Go,
  type Inlay,
  type Layer,
  type Level,
  type Pattern,
  type PatternLayout,
  type Profile,
  type Sheets,
  type Relief,
  type Sketch,
  type SketchCurve,
  type SketchPoint,
  type StartFrom,
  type TextItem,
  type Stock,
  type Tool,
  type ToolCut,
  type Toolpath,
  type Variable,
} from './model';
import { isDimension, orderRefs } from './constraints';
import { dist } from './geometry';
import { isBitType, readBit, readCutNumbers } from './bits';
import { checkText } from './textCommands';
import { checkCarve, checkStock, isReliefOp, validRampAngle } from './camCommands';
import { depthUnitsWritten, drawnValues, settleValues } from './formulas';
import { checkLayout, repeatPatterns, slimPicks } from './patterns';
import { applyVariableCommand } from './variables';
import { checkBoardName } from './boardCommands';
import { checkSheets } from './nestCommand';
import { followSides } from './followSides';
import { checkInlay } from './inlayCommands';
import { checkRelief } from './reliefCommands';

export const FILE_EXTENSION = 'billd';
const FORMAT = 'billdcam';

export function serializeDocument(doc: BilldDocument): string {
  return JSON.stringify({ format: FORMAT, ...doc }, null, 2) + '\n';
}

export class BilldFileError extends Error {}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Read a .billd file. Throws BilldFileError with a plain message if it can't. */
export function parseDocument(text: string): BilldDocument {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new BilldFileError('Not a BilldCAM file (not valid JSON)');
  }
  if (!isObject(raw) || raw.format !== FORMAT) throw new BilldFileError('Not a BilldCAM file');
  if (raw.version !== 1) throw new BilldFileError(`File version ${String(raw.version)} is not supported`);
  if (raw.units !== 'in' && raw.units !== 'mm') throw new BilldFileError('Units must be in or mm');
  if (!Array.isArray(raw.layers) || raw.layers.length === 0) throw new BilldFileError('File has no layers');

  const ids = new Set<string>();
  const layers: Layer[] = raw.layers.map((l, i) => {
    if (!isObject(l) || typeof l.id !== 'string' || typeof l.name !== 'string') {
      throw new BilldFileError(`Layer ${i + 1} is damaged`);
    }
    if (ids.has(l.id)) throw new BilldFileError(`Layer id ${l.id} is used twice`);
    ids.add(l.id);
    return {
      id: l.id,
      name: l.name,
      color: typeof l.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(l.color) ? l.color : LAYER_COLORS[0],
      visible: l.visible !== false,
      locked: l.locked === true,
    };
  });

  const first = layers[0] as Layer;
  const activeLayerId =
    typeof raw.activeLayerId === 'string' && ids.has(raw.activeLayerId) ? raw.activeLayerId : first.id;

  const sketch = parseSketch(raw.sketch, ids);
  const texts = parseTexts(raw.texts, sketch);
  const steps = parseSteps(raw.steps);
  const constraints = parseConstraints(raw.constraints, sketch);
  const fillets = parseFillets(raw.fillets, sketch);

  // nextId must stay above every id number already used.
  const allIds = [...ids, ...Object.keys(sketch.points), ...Object.keys(sketch.curves), ...texts.map((t) => t.id), ...steps.map((s) => s.id), ...Object.keys(constraints), ...fillets.map((f) => f.id)];
  // An X/Y zero point that is gone still holds its number: a new point must never take it and become zero.
  const setups = [raw, ...(Array.isArray(raw.boards) ? raw.boards.map((b) => (isObject(b) ? b.setup : null)) : [])];
  for (const s of setups) if (isObject(s) && isObject(s.stock) && isObject(s.stock.xyZero) && typeof s.stock.xyZero.pointId === 'string') allIds.push(s.stock.xyZero.pointId);
  const highest = Math.max(0, ...allIds.map((id) => Number(/^[A-Z](\d+)$/.exec(id)?.[1] ?? 0)));
  const nextId = Math.max(typeof raw.nextId === 'number' ? Math.trunc(raw.nextId) : 0, highest + 1);

  const base: BilldDocument = { version: 1, units: raw.units, layers, activeLayerId, sketch, texts, constraints, fillets, variables: [], patterns: [], steps, stock: null, toolpaths: [], nextId };
  const stock = parseStock(raw.stock, base);
  const toolpaths = parseToolpaths(raw.toolpaths, stock);
  const variables = parseVariables(raw.variables, base);
  const patterns = parsePatterns(raw.patterns);
  const patHighest = Math.max(0, ...patterns.map((p) => Number(p.id.slice(1))));
  const varHighest = Math.max(0, ...variables.map((v) => Number(/^[A-Z](\d+)$/.exec(v.id)?.[1] ?? 0)));
  const sheets = parseSheets(raw.sheets);
  const boards = parseBoards(raw.boards, base, stock);
  if (stock?.size.kind === 'side' && !boards) throw new BilldFileError('Stock setup is damaged');
  const reliefs = parseReliefs(raw.reliefs);
  const inlays = parseInlays(raw.inlays, stock, toolpaths, boards);
  const later = [...toolpaths, ...reliefs, ...(inlays ?? []), ...(boards ?? []).flatMap((b) => [b, ...(b.setup?.toolpaths ?? [])])].map((t) => t.id);
  if (new Set(later).size !== later.length) throw new BilldFileError('Stock list is damaged: a toolpath is in two places');
  const laterHighest = Math.max(0, ...later.map((id) => Number(/^[A-Z](\d+)$/.exec(id)?.[1] ?? 0)));
  // Equations are worked out again, so a file edited by hand opens with the numbers its equations give.
  const settled = settleValues(depthUnitsWritten({ ...base, stock, ...(sheets ? { sheets } : {}), toolpaths, ...(boards ? { boards } : {}), ...(inlays ? { inlays } : {}), ...(reliefs.length ? { reliefs } : {}), variables, patterns, nextId: Math.max(nextId, laterHighest + 1, varHighest + 1, patHighest + 1) }));
  if (typeof settled === 'string') throw new BilldFileError(settled);
  const sizes = drawnValues(settled);
  if (typeof sizes === 'string') throw new BilldFileError(sizes);
  const doc = repeatPatterns(settled);
  if (typeof doc === 'string') throw new BilldFileError(doc);
  return slimPicks(followSides(doc));
}

/** Boards. Jobs with just the one stock have none. The open one's setup is the job's own stock and toolpaths. */
function parseBoards(raw: unknown, base: BilldDocument, open: Stock | null): Board[] | null {
  if (raw === undefined || raw === null) return null;
  const bad = (why = 'Stock list is damaged') => new BilldFileError(why);
  if (!Array.isArray(raw) || !open) throw bad();
  const boards = raw.map((b): Board => {
    if (!isObject(b) || typeof b.id !== 'string' || typeof b.name !== 'string') throw bad();
    const inlay = typeof b.inlay === 'string' ? { inlay: b.inlay } : {};
    if (b.setup === null) return { id: b.id, name: b.name, setup: null, ...inlay };
    if (!isObject(b.setup)) throw bad();
    const stock = parseStock(b.setup.stock, base);
    if (!stock) throw bad();
    const sheets = parseSheets(b.setup.sheets);
    return { id: b.id, name: b.name, setup: { stock, ...(sheets ? { sheets } : {}), toolpaths: parseToolpaths(b.setup.toolpaths, stock) }, ...inlay };
  });
  if (boards.filter((b) => b.setup === null).length !== 1) throw bad();
  for (const b of boards) {
    const err = checkBoardName(boards, b.name, b.id);
    if (err) throw bad(`Stock list is damaged: ${err}`);
  }
  return boards;
}

/** Equations typed into boxes, by box. */
function parseExprs(raw: unknown, bad: () => Error): { exprs?: Record<string, string> } {
  if (raw === undefined) return {};
  if (!isObject(raw) || !Object.values(raw).every((t) => typeof t === 'string' && t.trim())) throw bad();
  return { exprs: { ...raw } as Record<string, string> };
}

/** Named values. Files from before variables have none. */
function parseVariables(raw: unknown, base: BilldDocument): Variable[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new BilldFileError('Variables are damaged');
  let doc = base;
  return raw.map((v, i) => {
    const bad = () => new BilldFileError(`Variable ${i + 1} is damaged`);
    if (!isObject(v) || typeof v.id !== 'string' || typeof v.name !== 'string' || !num(v.value)) throw bad();
    if ((v.kind !== 'length' && v.kind !== 'number') || (v.expr !== undefined && typeof v.expr !== 'string')) throw bad();
    if (doc.variables.some((x) => x.id === v.id)) throw bad();
    // The same name rules as in the app.
    const r = applyVariableCommand(doc, { type: 'addVariable', name: v.name, text: '1', kind: v.kind });
    if (!r.ok) throw new BilldFileError(`Variable ${i + 1}: ${r.error}`);
    const out: Variable = { id: v.id, name: v.name, kind: v.kind, value: v.value, ...(v.expr !== undefined ? { expr: v.expr } : {}) };
    doc = { ...doc, variables: [...doc.variables, out] };
    return out;
  });
}

/** Patterns. Files from before them have none. Their copies are made again from the originals. */
function parsePatterns(raw: unknown): Pattern[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new BilldFileError('Patterns are damaged');
  const ids = new Set<string>();
  return raw.map((p, i) => {
    const bad = () => new BilldFileError(`Pattern ${i + 1} is damaged`);
    const strings = (v: unknown): string[] => {
      if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw bad();
      return v as string[];
    };
    if (!isObject(p) || typeof p.id !== 'string' || !/^A\d+$/.test(p.id) || ids.has(p.id) || typeof p.name !== 'string' || !isObject(p.layout)) throw bad();
    const of = strings(p.of);
    if (!of.every((x) => ids.has(x))) throw bad();
    ids.add(p.id);
    const l = p.layout;
    let layout: PatternLayout;
    if (l.kind === 'grid' && num(l.cols) && num(l.dx) && num(l.rows) && num(l.dy) && num(l.angle)) {
      layout = { kind: 'grid', cols: l.cols, dx: l.dx, rows: l.rows, dy: l.dy, angle: l.angle };
    } else if (l.kind === 'circle' && num(l.count) && num(l.x) && num(l.y) && num(l.sweep)) {
      layout = { kind: 'circle', count: l.count, x: l.x, y: l.y, sweep: l.sweep, turn: l.turn !== false, ...(typeof l.pointId === 'string' ? { pointId: l.pointId } : {}) };
    } else throw bad();
    if (checkLayout(layout)) throw bad();
    return { id: p.id, name: p.name, sources: strings(p.sources), of, layout, cuts: p.cuts !== false, skip: strings(p.skip), ...parseExprs(p.exprs, bad) };
  });
}

/** Inlays, each with its toolpaths and the one stock its plug is cut from. Jobs without any have none. */
function parseInlays(raw: unknown, open: Stock | null, toolpaths: readonly Toolpath[], boards: readonly Board[] | null): Inlay[] | null {
  const bad = (why?: string) => new BilldFileError(why ? `Inlay is damaged: ${why}` : 'Inlay is damaged');
  if (raw !== undefined && raw !== null && !Array.isArray(raw)) throw bad();
  const list = ((raw ?? []) as unknown[]).map((n): Inlay => {
    if (!isObject(n) || typeof n.id !== 'string' || typeof n.name !== 'string' || (n.kind !== 'v' && n.kind !== 'straight')) throw bad();
    if (!Array.isArray(n.shapes) || !n.shapes.every((k) => typeof k === 'string')) throw bad();
    if (!num(n.pocketDepth) || !num(n.glueGap) || !num(n.sawGap) || !num(n.clearance)) throw bad();
    const inlay: Inlay = { id: n.id, name: n.name, kind: n.kind, shapes: n.shapes as string[], pocketDepth: n.pocketDepth, glueGap: n.glueGap, sawGap: n.sawGap, clearance: n.clearance };
    const err = checkInlay(inlay);
    if (err) throw bad(err);
    return inlay;
  });
  const setups = [{ inlay: boards?.find((b) => b.setup === null)?.inlay, stock: open, toolpaths }, ...(boards ?? []).flatMap((b) => (b.setup ? [{ inlay: b.inlay, ...b.setup }] : []))];
  const ids = new Set(list.map((n) => n.id));
  for (const s of setups) {
    if ((s.stock?.size.kind === 'inlay') !== (s.inlay !== undefined)) throw bad();
    if (s.inlay !== undefined && !ids.has(s.inlay)) throw bad();
    if (s.toolpaths.some((t) => t.inlay !== undefined && (!ids.has(t.inlay) || (s.inlay !== undefined && t.inlay !== s.inlay)))) throw bad();
  }
  for (const id of ids) if (setups.filter((s) => s.inlay === id).length !== 1 || !setups.some((s) => s.inlay === undefined && s.toolpaths.some((t) => t.inlay === id))) throw bad();
  return list.length ? list : null;
}

/** 3D models. Jobs from before 3D carving have none. */
function parseReliefs(raw: unknown): Relief[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new BilldFileError('3D model list is damaged');
  const ids = new Set<string>();
  return raw.map((r, i) => {
    const bad = () => new BilldFileError(`3D model ${i + 1} is damaged`);
    const three = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every(num);
    if (!isObject(r) || typeof r.id !== 'string' || ids.has(r.id) || typeof r.name !== 'string' || !isObject(r.mesh)) throw bad();
    ids.add(r.id);
    const { verts, tris } = r.mesh;
    if (typeof verts !== 'string' || typeof tris !== 'string' || !verts || !tris) throw bad();
    if (!num(r.triangles) || !three(r.natural) || !three(r.size) || !num(r.angle) || !num(r.x) || !num(r.y) || !num(r.depth)) throw bad();
    const relief: Relief = {
      id: r.id,
      name: r.name,
      mesh: { verts, tris },
      triangles: r.triangles,
      natural: [r.natural[0], r.natural[1], r.natural[2]],
      up: r.up as Relief['up'],
      size: [r.size[0], r.size[1], r.size[2]],
      angle: r.angle,
      x: r.x,
      y: r.y,
      depth: r.depth,
      visible: r.visible !== false,
    };
    if (checkRelief(relief) || !r.natural.every((v) => (v as number) >= 0)) throw bad();
    return relief;
  });
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function parseSketch(raw: unknown, layerIds: Set<string>): Sketch {
  if (raw === undefined) return { points: {}, curves: {} };
  if (!isObject(raw) || !isObject(raw.points) || !isObject(raw.curves)) throw new BilldFileError('Sketch is damaged');

  const points: Record<string, SketchPoint> = {};
  for (const [key, p] of Object.entries(raw.points)) {
    if (!isObject(p) || p.id !== key || !num(p.x) || !num(p.y)) throw new BilldFileError(`Sketch point ${key} is damaged`);
    points[key] = { id: key, x: p.x, y: p.y };
  }

  const curves: Record<string, SketchCurve> = {};
  for (const [key, c] of Object.entries(raw.curves)) {
    const bad = () => new BilldFileError(`Sketch curve ${key} is damaged`);
    if (!isObject(c) || c.id !== key || typeof c.layerId !== 'string') throw bad();
    if (!layerIds.has(c.layerId)) throw new BilldFileError(`Sketch curve ${key} is on a missing layer`);
    const ref = (v: unknown): string => {
      if (typeof v !== 'string' || !points[v]) throw bad();
      return v;
    };
    let curve: SketchCurve;
    if (c.kind === 'line') curve = { id: key, layerId: c.layerId, kind: 'line', a: ref(c.a), b: ref(c.b) };
    else if (c.kind === 'arc') {
      curve = { id: key, layerId: c.layerId, kind: 'arc', center: ref(c.center), start: ref(c.start), end: ref(c.end) };
      const at = (id: string): [number, number] => [points[id]!.x, points[id]!.y];
      const r = dist(at(curve.center), at(curve.start));
      if (r <= 0 || Math.abs(dist(at(curve.center), at(curve.end)) - r) > 1e-6 * Math.max(1, r)) throw bad();
    } else if (c.kind === 'bezier') {
      curve = { id: key, layerId: c.layerId, kind: 'bezier', a: ref(c.a), c1: ref(c.c1), c2: ref(c.c2), b: ref(c.b) };
    } else if (c.kind === 'circle') {
      if (!num(c.r) || c.r <= 0) throw bad();
      curve = { id: key, layerId: c.layerId, kind: 'circle', center: ref(c.center), r: c.r };
    } else throw bad();
    curves[key] = curve;
  }

  // Points no curve uses are dropped, as the app never keeps them.
  const used = new Set(Object.values(curves).flatMap(curvePointIds));
  for (const id of Object.keys(points)) if (!used.has(id)) delete points[id];
  return { points, curves };
}

/** Editable text. Files from before the text tool have none. */
function parseTexts(raw: unknown, sketch: Sketch): TextItem[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new BilldFileError('Text list is damaged');
  const used = new Set<string>();
  const ids = new Set<string>();
  return raw.map((t, i) => {
    const bad = () => new BilldFileError(`Text ${i + 1} is damaged`);
    if (!isObject(t) || typeof t.id !== 'string' || ids.has(t.id) || typeof t.text !== 'string') throw bad();
    ids.add(t.id);
    const { font, at, anchor } = t;
    if (!isObject(font) || typeof font.family !== 'string' || typeof font.style !== 'string') throw bad();
    if (!isObject(at) || !num(at.x) || !num(at.y) || !isObject(anchor) || !num(anchor.fx) || !num(anchor.fy)) throw bad();
    if (!num(t.height) || !num(t.letterSpacing) || !num(t.lineSpacing) || !num(t.angle)) throw bad();
    if (t.align !== 'left' && t.align !== 'center' && t.align !== 'right') throw bad();
    if (!Array.isArray(t.curves) || t.curves.length === 0) throw bad();
    const curves = t.curves.map((id: unknown) => {
      // A curve belongs to one text at most.
      if (typeof id !== 'string' || !Object.hasOwn(sketch.curves, id) || used.has(id)) throw bad();
      used.add(id);
      return id;
    });
    const item: TextItem = {
      id: t.id,
      text: t.text,
      font: { family: font.family, style: font.style },
      height: t.height,
      align: t.align,
      letterSpacing: t.letterSpacing,
      lineSpacing: t.lineSpacing,
      at: { x: at.x, y: at.y },
      anchor: { fx: anchor.fx, fy: anchor.fy },
      angle: t.angle,
      curves,
    };
    if (checkText(item)) throw bad();
    return item;
  });
}

/** The feature list. Files from before stage 4 have none. */
function parseSteps(raw: unknown): BuildStep[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new BilldFileError('Feature list is damaged');
  const ids = new Set<string>();
  return raw.map((s, i) => {
    const bad = () => new BilldFileError(`Feature ${i + 1} is damaged`);
    if (!isObject(s) || typeof s.id !== 'string' || ids.has(s.id) || typeof s.name !== 'string') throw bad();
    ids.add(s.id);
    if (s.kind !== 'extrude' && s.kind !== 'cut' && s.kind !== 'carve') throw bad();
    if (!Array.isArray(s.profiles)) throw bad();
    const profiles: Profile[] = s.profiles.map((p) => {
      if (!isObject(p) || typeof p.key !== 'string') throw bad();
      if (p.kind === 'shape') return { kind: 'shape', key: p.key };
      if (p.kind === 'area' && Array.isArray(p.holes) && p.holes.every((h) => typeof h === 'string')) return { kind: 'area', key: p.key, holes: p.holes as string[] };
      throw bad();
    });
    const level = (l: unknown): Level => {
      if (isObject(l) && l.kind === 'height' && num(l.z)) return { kind: 'height', z: l.z };
      if (isObject(l) && l.kind === 'value' && typeof l.stepId === 'string' && (l.value === 'top' || l.value === 'bottom')) {
        return { kind: 'value', stepId: l.stepId, value: l.value };
      }
      throw bad();
    };
    const st = s.start;
    const start: StartFrom = isObject(st) && (st.kind === 'sketch' || st.kind === 'top') ? { kind: st.kind } : level(st);
    const g = s.go;
    let go: Go;
    if (isObject(g) && g.kind === 'distance' && num(g.d) && g.d > 0) go = { kind: 'distance', d: g.d };
    else if (isObject(g) && g.kind === 'upTo') go = { kind: 'upTo', level: level(g.level) };
    else if (isObject(g) && g.kind === 'through') go = { kind: 'through' };
    else throw bad();
    const step: BuildStep = { id: s.id, name: s.name, autoName: s.autoName !== false, kind: s.kind, profiles, start, go, ...parseExprs(s.exprs, bad), enabled: s.enabled !== false, ...(s.side === 'bottom' && s.kind !== 'extrude' ? { side: 'bottom' as const } : {}) };
    if (s.kind !== 'carve') return step;
    const a = num(s.wallAngle) && s.wallAngle >= 0 && s.wallAngle < 89 ? s.wallAngle : 30;
    return { ...step, wallAngle: a };
  });
}

/** Dimensions and constraints. Files from before stage 6 have none. */
function parseConstraints(raw: unknown, sketch: Sketch): Record<string, Constraint> {
  if (raw === undefined) return {};
  if (!isObject(raw)) throw new BilldFileError('Constraints are damaged');
  const out: Record<string, Constraint> = {};
  for (const [id, c] of Object.entries(raw)) {
    const bad = () => new BilldFileError(`Constraint ${id} is damaged`);
    if (!isObject(c) || c.id !== id || typeof c.kind !== 'string' || !Array.isArray(c.refs) || !c.refs.every((r) => typeof r === 'string')) throw bad();
    const kind = c.kind as Constraint['kind'];
    const refs = orderRefs(sketch, kind, c.refs as string[]);
    if (!refs) throw bad();
    // Kept in the order they were saved: it says which end of a size stays put.
    const base = { id, kind, refs: c.refs as string[] } as Constraint;
    if (!isDimension(base)) {
      out[id] = base;
      continue;
    }
    if (c.value !== null && !(num(c.value) && c.value > 0 && (kind !== 'angle' || c.value < 180))) throw bad();
    const flip = c.flip;
    if (kind === 'angle' && !(Array.isArray(flip) && flip.length === 2 && flip.every((f) => typeof f === 'boolean'))) throw bad();
    const label = c.label;
    if (label !== undefined && !(Array.isArray(label) && label.length === 2 && label.every(num))) throw bad();
    out[id] = { ...base, value: c.value as number | null, ...(kind === 'angle' ? { flip: flip as [boolean, boolean] } : {}), ...(c.value !== null && typeof c.expr === 'string' && c.expr.trim() ? { expr: c.expr } : {}), ...(label ? { label: label as [number, number] } : {}) };
  }
  return out;
}

const CORNER_KINDS: ReadonlySet<CornerKind> = new Set(['fillet', 'chamfer', 'dogbone', 'tbone'] as const);

function parseFillets(raw: unknown, sketch: Sketch): Fillet[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new BilldFileError('Fillets are damaged');
  const ids = new Set<string>();
  const corners = new Set<string>();
  return raw.map((f, i) => {
    const bad = () => new BilldFileError(`Fillet ${i + 1} is damaged`);
    if (!isObject(f) || typeof f.id !== 'string' || ids.has(f.id) || !CORNER_KINDS.has(f.kind as CornerKind) || (f.into !== undefined && f.into !== 'long' && f.into !== 'short') || !num(f.size) || f.size <= 0) throw bad();
    ids.add(f.id);
    if (!Array.isArray(f.points) || f.points.length === 0) throw bad();
    for (const p of f.points) {
      if (typeof p !== 'string' || !Object.hasOwn(sketch.points, p) || corners.has(p)) throw bad();
      corners.add(p);
    }
    return { id: f.id, kind: f.kind as CornerKind, size: f.size, ...(typeof f.expr === 'string' && f.expr.trim() ? { expr: f.expr } : {}), ...(f.into ? { into: f.into as 'long' | 'short' } : {}), points: f.points as string[] };
  });
}

/** Stock setup. Files from before stage 5 have none. */
function parseStock(raw: unknown, doc: BilldDocument): Stock | null {
  if (raw === undefined || raw === null) return null;
  const bad = (why = 'Stock setup is damaged') => new BilldFileError(why);
  if (!isObject(raw) || !isObject(raw.size) || !isObject(raw.thickness) || !isObject(raw.xyZero) || !isObject(raw.material)) throw bad();
  // Rebuild the object field by field, so nothing unexpected rides along in the job.
  const z = raw.size;
  const size: Stock['size'] =
    z.kind === 'box' && num(z.minX) && num(z.minY) && num(z.maxX) && num(z.maxY)
      ? { kind: 'box', minX: z.minX, minY: z.minY, maxX: z.maxX, maxY: z.maxY }
      : z.kind === 'shape' && typeof z.key === 'string' && num(z.margin)
        ? { kind: 'shape', key: z.key, margin: z.margin }
        : z.kind === 'inlay' && num(z.margin)
        ? { kind: 'inlay', margin: z.margin }
        : z.kind === 'side' && typeof z.edge === 'string' && num(z.margin) && num(z.x) && num(z.y) && num(z.w) && num(z.l) && num(z.h) && Array.isArray(z.curves) && z.curves.every((c) => typeof c === 'string' && Object.hasOwn(doc.sketch.curves, c))
        ? { kind: 'side', edge: z.edge, turned: z.turned === true, margin: z.margin, x: z.x, y: z.y, w: z.w, l: z.l, h: z.h, curves: z.curves as string[] }
        : (() => {
            throw bad();
          })();
  const th = raw.thickness;
  const thickness: Stock['thickness'] = th.kind === 'custom' && num(th.t) ? { kind: 'custom', t: th.t } : { kind: 'model' };
  const xy = raw.xyZero;
  let xyZero: Stock['xyZero'];
  if (xy.kind === 'anchor' && (xy.fx === 0 || xy.fx === 0.5 || xy.fx === 1) && (xy.fy === 0 || xy.fy === 0.5 || xy.fy === 1)) xyZero = { kind: 'anchor', fx: xy.fx, fy: xy.fy };
  else if (xy.kind === 'point' && typeof xy.pointId === 'string') xyZero = { kind: 'point', pointId: xy.pointId };
  else if (xy.kind === 'xy' && num(xy.x) && num(xy.y)) xyZero = { kind: 'xy', x: xy.x, y: xy.y };
  else throw bad();
  const m = raw.material;
  if (typeof m.id !== 'string' || typeof m.name !== 'string' || typeof m.pocketTool !== 'string' || typeof m.profileTool !== 'string') throw bad();
  if (!Array.isArray(m.tools) || !Array.isArray(m.cuts) || !num(m.tabWidth) || !num(m.tabHeight)) throw bad();
  const tools = m.tools.map((t): Tool => {
    const bit = readBit(t);
    if (!bit) {
      if (isObject(t) && typeof t.name === 'string' && typeof t.type === 'string' && !isBitType(t.type)) throw new BilldFileError(`${t.name}: this version doesn’t have the “${t.type}” bit type`);
      throw bad();
    }
    return bit;
  });
  const cuts = m.cuts.map((c): ToolCut => {
    const cut = isObject(c) && typeof c.toolId === 'string' ? readCutNumbers(c) : null;
    if (!cut) throw bad();
    return { toolId: (c as { toolId: string }).toolId, ...cut };
  });
  const one: Stock = {
    size,
    thickness,
    modelAt: raw.modelAt === 'bottom' ? 'bottom' : 'top',
    zZero: raw.zZero === 'bottom' ? 'bottom' : 'top',
    xyZero,
    safeZ: num(raw.safeZ) ? raw.safeZ : 5.08,
    material: { id: m.id, name: m.name, pocketTool: m.pocketTool, profileTool: m.profileTool, tools, cuts, tabWidth: m.tabWidth, tabHeight: m.tabHeight },
    ...parseExprs(raw.exprs, bad),
  };
  const end = raw.endAt;
  if (end !== undefined && (!isObject(end) || !num(end.x) || !num(end.y) || !num(end.z))) throw bad();
  const two = raw.twoSided;
  let twoSided: Stock['twoSided'];
  if (two !== undefined) {
    if (!isObject(two) || (two.turn !== 'leftRight' && two.turn !== 'frontBack') || (two.first !== 'top' && two.first !== 'bottom')) throw bad();
    const p = two.pins;
    if (p !== undefined && (!isObject(p) || !num(p.diameter) || !num(p.near) || !num(p.far) || !num(p.into))) throw bad();
    twoSided = { turn: two.turn, first: two.first, ...(p ? { pins: { diameter: p.diameter as number, near: p.near as number, far: p.far as number, into: p.into as number } } : {}) };
  }
  const slide = raw.tiling;
  let tiling: Stock['tiling'];
  if (slide !== undefined) {
    if (!isObject(slide) || (slide.axis !== 'x' && slide.axis !== 'y') || !num(slide.reach)) throw bad();
    const p = slide.pins;
    if (p !== undefined && (!isObject(p) || !num(p.diameter) || !num(p.end) || !num(p.near) || !num(p.far) || !num(p.into))) throw bad();
    tiling = { axis: slide.axis, reach: slide.reach, ...(p ? { pins: { diameter: p.diameter as number, end: p.end as number, near: p.near as number, far: p.far as number, into: p.into as number } } : {}) };
  }
  const stock: Stock = { ...one, ...(twoSided ? { twoSided } : {}), ...(tiling ? { tiling } : {}), ...(end ? { endAt: { x: end.x as number, y: end.y as number, z: end.z as number } } : {}) };
  // Older versions could save a job after its X/Y zero point was deleted. It opens
  // as it is; the plan asks for a new zero and makes no G-code until there is one.
  const zeroGone = xyZero.kind === 'point' && !doc.sketch.points[xyZero.pointId];
  const err = checkStock(doc, zeroGone ? { ...stock, xyZero: { kind: 'xy', x: 0, y: 0 } } : stock);
  if (err) throw bad(`Stock setup is damaged: ${err}`);
  return stock;
}

/** Sheets from nesting. Jobs that were never nested have none. */
function parseSheets(raw: unknown): Sheets | null {
  if (raw === undefined || raw === null) return null;
  const bad = () => new BilldFileError('Sheets are damaged');
  if (!isObject(raw) || !isObject(raw.box) || !num(raw.count) || !num(raw.pitch) || !num(raw.active)) throw bad();
  const b = raw.box;
  if (!num(b.minX) || !num(b.minY) || !num(b.maxX) || !num(b.maxY)) throw bad();
  const s: Sheets = { count: raw.count, pitch: raw.pitch, active: raw.active, box: { minX: b.minX, minY: b.minY, maxX: b.maxX, maxY: b.maxY } };
  if (checkSheets(s)) throw bad();
  return s;
}

const OPS = new Set(['pocket', 'vcarve', 'profileOutside', 'profileInside', 'relief3dRough', 'relief3dFinish']);

/**
 * Accepted toolpaths. Files from before stage 5 have none. A job whose stock was
 * removed keeps its toolpaths; there is no bit list to check them against then
 * (setStock gives any bit that is missing a replacement).
 */
function parseToolpaths(raw: unknown, stock: Stock | null): Toolpath[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new BilldFileError('Toolpath list is damaged');
  const ids = new Set<string>();
  const tools = stock && new Set(stock.material.tools.map((t) => t.id));
  return raw.map((t, i) => {
    const bad = () => new BilldFileError(`Toolpath ${i + 1} is damaged`);
    if (!isObject(t) || typeof t.id !== 'string' || ids.has(t.id) || typeof t.key !== 'string' || typeof t.name !== 'string') throw bad();
    ids.add(t.id);
    if (typeof t.op !== 'string' || typeof t.toolId !== 'string') throw bad();
    if (!OPS.has(t.op)) throw new BilldFileError(`${t.name}: this version doesn’t have the “${t.op}” operation`);
    if (tools && !tools.has(t.toolId)) throw bad();
    const opt = (k: string, ok: (v: number) => boolean) => {
      const v = t[k];
      if (v === undefined) return {};
      if (!num(v) || !ok(v)) throw bad();
      return { [k]: v };
    };
    const p = (v: number) => v > 0;
    if (!num(t.tabs) || !Number.isInteger(t.tabs) || t.tabs < 0 || t.tabs > 32) throw bad();
    const extra: Partial<Toolpath> = t.side === 'bottom' ? { side: 'bottom' } : {};
    if (t.shapes !== undefined) {
      if (!Array.isArray(t.shapes) || !t.shapes.every((k) => typeof k === 'string')) throw bad();
      Object.assign(extra, { shapes: t.shapes });
    }
    Object.assign(extra, opt('startDepth', (v) => v >= 0), opt('cutDepth', p));
    for (const k of ['startDepthUnits', 'cutDepthUnits'] as const) {
      if (t[k] === undefined) continue;
      if (t[k] !== 'in' && t[k] !== 'mm') throw bad();
      Object.assign(extra, { [k]: t[k] });
    }
    for (const k of ['startDepthExpr', 'cutDepthExpr'] as const) {
      if (t[k] === undefined) continue;
      if (typeof t[k] !== 'string') throw bad();
      Object.assign(extra, { [k]: t[k] });
    }
    if (t.singleDepth === true) Object.assign(extra, { singleDepth: true });
    Object.assign(extra, opt('tabWidth', p), opt('tabHeight', p), opt('restFrom', p));
    if (t.tabShape !== undefined) {
      if (t.tabShape !== 'angled' && t.tabShape !== 'domed') throw bad();
      Object.assign(extra, { tabShape: t.tabShape });
    }
    if (t.tabPoints !== undefined) {
      if (!Array.isArray(t.tabPoints) || t.tabPoints.length > 32 || !t.tabPoints.every((q) => isObject(q) && num(q.x) && num(q.y))) throw bad();
      Object.assign(extra, { tabPoints: t.tabPoints.map((q) => ({ x: q.x as number, y: q.y as number })) });
    }
    for (const k of ['leaveSides', 'leaveBottom'] as const) {
      if (t[k] === undefined) continue;
      if (typeof t[k] !== 'number' || !Number.isFinite(t[k])) throw bad();
      Object.assign(extra, { [k]: t[k] });
    }
    Object.assign(extra, parseExprs(t.exprs, bad));
    if (t.inlay !== undefined) {
      if (typeof t.inlay !== 'string') throw bad();
      Object.assign(extra, { inlay: t.inlay });
    }
    if (t.clears !== undefined) {
      if (typeof t.clears !== 'string') throw bad();
      Object.assign(extra, { clears: t.clears });
    }
    if (t.rest !== undefined) {
      if (typeof t.rest !== 'string') throw bad();
      Object.assign(extra, { rest: t.rest });
    }
    const bf = t.bottomFinish;
    if (bf !== undefined) {
      if (!isObject(bf) || !num(bf.leave) || bf.leave < 0 || (bf.stepover !== undefined && !num(bf.stepover))) throw bad();
      Object.assign(extra, { bottomFinish: { passes: num(bf.passes) ? bf.passes : 1, leave: bf.leave, ...(num(bf.stepover) ? { stepover: bf.stepover } : {}) } });
    }
    const sf = t.sideFinish;
    if (sf !== undefined) {
      if (!isObject(sf) || !num(sf.passes) || (sf.step !== undefined && !num(sf.step))) throw bad();
      Object.assign(extra, {
        sideFinish: { passes: sf.passes, reverse: sf.reverse === true, ...(num(sf.step) ? { step: sf.step } : {}), ...(num(sf.depth) ? { depth: sf.depth } : {}), ...(num(sf.feed) ? { feed: sf.feed } : {}), ...(sf.repeat === true ? { repeat: true } : {}) },
      });
    }
    if (isReliefOp(t.op as Toolpath['op'])) {
      const c = t.carve;
      if (!isObject(c) || typeof c.relief !== 'string') throw bad();
      const carve = {
        relief: c.relief,
        area: c.area === 'box' ? 'box' : 'outline',
        ...(num(c.leave) ? { leave: c.leave } : {}),
        ...(num(c.angle) ? { angle: c.angle } : {}),
        ...(c.cross === true ? { cross: true } : {}),
      } as const;
      if (checkCarve(carve)) throw bad();
      Object.assign(extra, { carve });
    }
    return {
      id: t.id,
      key: t.key,
      name: t.name,
      op: t.op as Toolpath['op'],
      toolId: t.toolId,
      ...opt('rpm', p),
      ...opt('feed', p),
      ...opt('plunge', p),
      ...opt('stepdown', p),
      ...opt('stepover', (v) => v >= 0.05 && v <= 0.9),
      ...opt('rampAngle', validRampAngle),
      ...(t.plungeStraight === true ? { plungeStraight: true } : {}),
      ...(t.evenPasses === true ? { evenPasses: true } : {}),
      direction: t.direction === 'conventional' ? 'conventional' : 'climb',
      tabs: t.tabs,
      enabled: t.enabled !== false,
      ...extra,
    };
  });
}
