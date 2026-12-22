// The .billd job file: plain JSON, so it can be read, diffed and repaired by hand.
// Only what the user made is saved. Anything that can be worked out again
// (3D solid, toolpaths) is rebuilt on open.

import {
  LAYER_COLORS,
  curvePointIds,
  type BilldDocument,
  type BuildStep,
  type Constraint,
  type CornerKind,
  type Fillet,
  type Go,
  type Layer,
  type Level,
  type Profile,
  type Sketch,
  type SketchCurve,
  type SketchPoint,
  type StartFrom,
  type Stock,
  type Tool,
  type ToolCut,
  type Toolpath,
} from './model';
import { isDimension, orderRefs } from './constraints';
import { dist } from './geometry';
import { checkStock } from './camCommands';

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
  const steps = parseSteps(raw.steps);
  const constraints = parseConstraints(raw.constraints, sketch);
  const fillets = parseFillets(raw.fillets, sketch);

  // nextId must stay above every id number already used.
  const allIds = [...ids, ...Object.keys(sketch.points), ...Object.keys(sketch.curves), ...steps.map((s) => s.id), ...Object.keys(constraints), ...fillets.map((f) => f.id)];
  const highest = Math.max(0, ...allIds.map((id) => Number(/^[A-Z](\d+)$/.exec(id)?.[1] ?? 0)));
  const nextId = Math.max(typeof raw.nextId === 'number' ? Math.trunc(raw.nextId) : 0, highest + 1);

  const base: BilldDocument = { version: 1, units: raw.units, layers, activeLayerId, sketch, constraints, fillets, steps, stock: null, toolpaths: [], nextId };
  const stock = parseStock(raw.stock, base);
  const toolpaths = parseToolpaths(raw.toolpaths, stock);
  const tpHighest = Math.max(0, ...toolpaths.map((t) => Number(/^[A-Z](\d+)$/.exec(t.id)?.[1] ?? 0)));
  return { ...base, stock, toolpaths, nextId: Math.max(nextId, tpHighest + 1) };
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
    const step: BuildStep = { id: s.id, name: s.name, autoName: s.autoName !== false, kind: s.kind, profiles, start, go, enabled: s.enabled !== false };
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
    out[id] = { ...base, value: c.value as number | null, ...(kind === 'angle' ? { flip: flip as [boolean, boolean] } : {}), ...(label ? { label: label as [number, number] } : {}) };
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
    return { id: f.id, kind: f.kind as CornerKind, size: f.size, ...(f.into ? { into: f.into as 'long' | 'short' } : {}), points: f.points as string[] };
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
    if (!isObject(t) || typeof t.id !== 'string' || typeof t.name !== 'string' || !num(t.diameter) || !num(t.flutes) || !num(t.number)) throw bad();
    if (t.type !== 'flat' && t.type !== 'ball' && t.type !== 'vbit') throw bad();
    return { id: t.id, name: t.name, type: t.type as Tool['type'], diameter: t.diameter, flutes: t.flutes, number: t.number, ...(num(t.angle) ? { angle: t.angle } : {}) };
  });
  const cuts = m.cuts.map((c) => {
    if (!isObject(c) || typeof c.toolId !== 'string') throw bad();
    const out: Record<string, unknown> = { toolId: c.toolId };
    for (const k of ['rpm', 'feed', 'plunge', 'stepdown', 'stepover'] as const) {
      if (c[k] === undefined) continue;
      if (!num(c[k])) throw bad();
      out[k] = c[k];
    }
    return out as unknown as ToolCut;
  });
  const stock: Stock = {
    size,
    thickness,
    modelAt: raw.modelAt === 'bottom' ? 'bottom' : 'top',
    zZero: raw.zZero === 'bottom' ? 'bottom' : 'top',
    xyZero,
    safeZ: num(raw.safeZ) ? raw.safeZ : 5.08,
    material: { id: m.id, name: m.name, pocketTool: m.pocketTool, profileTool: m.profileTool, tools, cuts, tabWidth: m.tabWidth, tabHeight: m.tabHeight },
  };
  const err = checkStock(doc, stock);
  if (err) throw bad(`Stock setup is damaged: ${err}`);
  return stock;
}

const OPS = new Set(['pocket', 'profileOutside', 'profileInside']);

/** Accepted toolpaths. Files from before stage 5 have none. */
function parseToolpaths(raw: unknown, stock: Stock | null): Toolpath[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new BilldFileError('Toolpath list is damaged');
  if (raw.length && !stock) throw new BilldFileError('Toolpaths need a stock setup');
  const ids = new Set<string>();
  const tools = new Set(stock?.material.tools.map((t) => t.id));
  return raw.map((t, i) => {
    const bad = () => new BilldFileError(`Toolpath ${i + 1} is damaged`);
    if (!isObject(t) || typeof t.id !== 'string' || ids.has(t.id) || typeof t.key !== 'string' || typeof t.name !== 'string') throw bad();
    ids.add(t.id);
    if (typeof t.op !== 'string' || !OPS.has(t.op) || typeof t.toolId !== 'string' || !tools.has(t.toolId)) throw bad();
    const opt = (k: string, ok: (v: number) => boolean) => {
      const v = t[k];
      if (v === undefined) return {};
      if (!num(v) || !ok(v)) throw bad();
      return { [k]: v };
    };
    const p = (v: number) => v > 0;
    if (!num(t.tabs) || !Number.isInteger(t.tabs) || t.tabs < 0 || t.tabs > 32) throw bad();
    const extra: Partial<Toolpath> = {};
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
    const bf = t.bottomFinish;
    if (bf !== undefined) {
      if (!isObject(bf) || !num(bf.leave) || bf.leave < 0 || (bf.stepover !== undefined && !num(bf.stepover))) throw bad();
      Object.assign(extra, { bottomFinish: { passes: num(bf.passes) ? bf.passes : 1, leave: bf.leave, ...(num(bf.stepover) ? { stepover: bf.stepover } : {}) } });
    }
    const sf = t.sideFinish;
    if (sf !== undefined) {
      if (!isObject(sf) || !num(sf.passes) || (sf.step !== undefined && !num(sf.step))) throw bad();
      Object.assign(extra, {
        sideFinish: { passes: sf.passes, reverse: sf.reverse === true, ...(num(sf.step) ? { step: sf.step } : {}), ...(num(sf.depth) ? { depth: sf.depth } : {}) },
      });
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
      direction: t.direction === 'conventional' ? 'conventional' : 'climb',
      tabs: t.tabs,
      enabled: t.enabled !== false,
      ...extra,
    };
  });
}
