// Where the bit library and the machine are kept: on this computer, in the app's own storage.

import { fromMaterials, readLibrary, starterLibrary, type BitLibrary } from '../cam/bitLibrary';
import type { EndAt, Tiling } from '../core/model';
import { MACHINES, type PostDefinition } from '../cam/post';

const KEY = 'billdcam.library.v3';
/**
 * The library from before there were more bit types. Read once, never written:
 * a version that doesn't know the new types would take the list for damaged.
 */
const V2_KEY = 'billdcam.library.v2';
/** Bit lists per material, from before the library. Read once, never written. */
const OLD_KEY = 'billdcam.materials.v1';
const MACHINE_KEY = 'billdcam.machine.v1';
const END_KEY = 'billdcam.endAt.v1';
const TRAVEL_KEY = 'billdcam.travel.v1';

function stored(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

export function loadLibrary(): BitLibrary {
  return readLibrary(stored(KEY)) ?? readLibrary(stored(V2_KEY)) ?? fromMaterials(stored(OLD_KEY)) ?? starterLibrary();
}

/** False when the computer wouldn't store it. */
export function saveLibrary(lib: BitLibrary): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(lib));
    return true;
  } catch {
    return false;
  }
}

/** The machine G-code is written for. It belongs to the shop, not the job, so job files don't carry it. */
export function loadMachine(): PostDefinition {
  try {
    const id = localStorage.getItem(MACHINE_KEY);
    return MACHINES.find((m) => m.id === id) ?? MACHINES[0]!;
  } catch {
    return MACHINES[0]!;
  }
}

export function saveMachine(m: PostDefinition): void {
  try {
    localStorage.setItem(MACHINE_KEY, m.id);
  } catch {
    // Storage may be off; the choice lasts until the app closes.
  }
}

/** The end position used last, to start from when a job turns one on. A job never gets it by itself. */
export function loadEndAt(): EndAt | null {
  const e = stored(END_KEY) as Partial<EndAt> | null;
  return e && [e.x, e.y, e.z].every((v) => typeof v === 'number' && Number.isFinite(v)) ? { x: e.x!, y: e.y!, z: e.z! } : null;
}

export function saveEndAt({ x, y, z }: EndAt): void {
  try {
    localStorage.setItem(END_KEY, JSON.stringify({ x, y, z }));
  } catch {
    // Storage may be off; the next job starts from X0 Y0.
  }
}

/** How far the machine moves along an axis, mm, as last typed for tiling. */
export function loadTravel(axis: Tiling['axis']): number | null {
  const v = (stored(TRAVEL_KEY) as Partial<Record<'x' | 'y', unknown>> | null)?.[axis];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

export function saveTravel({ axis, reach }: Tiling): void {
  try {
    localStorage.setItem(TRAVEL_KEY, JSON.stringify({ ...(stored(TRAVEL_KEY) as object | null), [axis]: reach }));
  } catch {
    // Storage may be off; the next job asks again.
  }
}
