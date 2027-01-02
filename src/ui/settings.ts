// What is set in the Settings window. It belongs to this computer: none of it
// is in a job, and none of it changes how a job is cut.

import type { Units } from '../core/units';
import type { DepthMode } from '../views/depthColors';
import type { Tested } from './phases';

export interface Settings {
  /** Units a new job starts in. */
  readonly units: Units;
  /** Depth map the 2D view starts with. */
  readonly depth: DepthMode;
}

export const DEFAULT_SETTINGS: Settings = { units: 'in', depth: 'grey' };

const KEY = 'billdcam.settings.v1';
const TESTED_KEY = 'billdcam.tested.v1';

function stored(key: string): Record<string, unknown> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    return typeof saved === 'object' && saved !== null ? (saved as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function keep(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage may be off; it lasts until the app closes.
  }
}

export function loadSettings(): Settings {
  const { units, depth } = stored(KEY);
  return {
    units: units === 'in' || units === 'mm' ? units : DEFAULT_SETTINGS.units,
    depth: depth === 'off' || depth === 'grey' || depth === 'heat' ? depth : DEFAULT_SETTINGS.depth,
  };
}

export const saveSettings = (s: Settings): void => keep(KEY, s);

export function loadTested(): Tested {
  return Object.fromEntries(Object.entries(stored(TESTED_KEY)).filter((e): e is [string, string] => typeof e[1] === 'string' && !Number.isNaN(Date.parse(e[1]))));
}

export const saveTested = (t: Tested): void => keep(TESTED_KEY, t);
