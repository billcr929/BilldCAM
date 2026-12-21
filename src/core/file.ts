// The .billd job file: plain JSON, so it can be read, diffed and repaired by hand.
// Only what the user made is saved. Anything that can be worked out again
// (3D solid, toolpaths) is rebuilt on open.

import { LAYER_COLORS, curvePointIds, type BilldDocument, type Layer, type Sketch, type SketchCurve, type SketchPoint } from './model';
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

  // nextId must stay above every id number already used.
  const allIds = [...ids, ...Object.keys(sketch.points), ...Object.keys(sketch.curves)];
  const highest = Math.max(0, ...allIds.map((id) => Number(/^[A-Z](\d+)$/.exec(id)?.[1] ?? 0)));
  const nextId = Math.max(typeof raw.nextId === 'number' ? Math.trunc(raw.nextId) : 0, highest + 1);

  return { version: 1, units: raw.units, layers, activeLayerId, sketch, nextId };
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
