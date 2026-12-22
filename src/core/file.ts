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
} from './model';
import { isDimension, orderRefs } from './constraints';
import { dist } from './geometry';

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

  return { version: 1, units: raw.units, layers, activeLayerId, sketch, constraints, fillets, steps, nextId };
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
