// The user's own materials and bits, kept on this computer so the next job
// starts with them. A job file still carries its own copy, so it opens the
// same anywhere.

import type { Material } from '../core/model';
import { MATERIALS } from '../cam/materials';

const KEY = 'billdcam.materials.v1';

export function loadMaterials(): Material[] {
  try {
    const raw = localStorage.getItem(KEY);
    const saved = raw ? (JSON.parse(raw) as Material[]) : [];
    if (!Array.isArray(saved)) return [...MATERIALS];
    // Starter materials the user never changed still show, after their own.
    const ids = new Set(saved.map((m) => m.id));
    return [...saved, ...MATERIALS.filter((m) => !ids.has(m.id))];
  } catch {
    return [...MATERIALS];
  }
}

/** Keep `m` (its bits and numbers) for later jobs. */
export function saveMaterial(m: Material): void {
  try {
    const raw = localStorage.getItem(KEY);
    const saved = raw ? (JSON.parse(raw) as Material[]) : [];
    const list = Array.isArray(saved) ? saved.filter((x) => x.id !== m.id) : [];
    localStorage.setItem(KEY, JSON.stringify([...list, m]));
  } catch {
    // Storage may be off; the job file still has the material.
  }
}
