// The .billd job file: plain JSON, so it can be read, diffed and repaired by hand.
// Only what the user made is saved. Anything that can be worked out again
// (3D solid, toolpaths) is rebuilt on open.

import { LAYER_COLORS, type BilldDocument, type Layer } from './model';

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

  // nextId must stay above every id number already used.
  const highest = Math.max(0, ...layers.map((l) => Number(/^L(\d+)$/.exec(l.id)?.[1] ?? 0)));
  const nextId = Math.max(typeof raw.nextId === 'number' ? Math.trunc(raw.nextId) : 0, highest + 1);

  return { version: 1, units: raw.units, layers, activeLayerId, nextId };
}
