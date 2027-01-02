// Commands for 3D models brought in from STL files.

import type { BilldDocument, Relief, ReliefUp } from './model';

export type ReliefSpec = Omit<Relief, 'id'>;
export type ReliefPatch = Partial<Omit<Relief, 'id' | 'mesh' | 'triangles' | 'natural'>>;

export type ReliefCommand =
  | { readonly type: 'addRelief'; readonly relief: ReliefSpec }
  | { readonly type: 'updateRelief'; readonly id: string; readonly patch: ReliefPatch }
  | { readonly type: 'deleteRelief'; readonly id: string };

type Result = { ok: true; doc: BilldDocument } | { ok: false; error: string };

export const RELIEF_UPS: readonly ReliefUp[] = ['z', '-z', 'y', '-y', 'x', '-x'];

/** The largest and smallest a model may be, mm. */
const MAX = 10_000;
const MIN = 0.01;

/** The model's own size as it lies with this side up: width, length, height. */
export function lying(natural: readonly [number, number, number], up: ReliefUp): [number, number, number] {
  const [x, y, z] = natural;
  return up === 'x' || up === '-x' ? [z, y, x] : up === 'y' || up === '-y' ? [x, z, y] : [x, y, z];
}

/** A flat model has no height of its own; give it a hair, so sizes can still be worked out. */
export const notFlat = (v: number) => Math.max(v, 1e-6);

export function checkRelief(r: ReliefPatch): string | null {
  if (r.name !== undefined && !r.name.trim()) return 'Name is empty';
  if (r.up !== undefined && !RELIEF_UPS.includes(r.up)) return 'Unknown side up';
  if (r.size !== undefined) {
    if (r.size.length !== 3 || !r.size.every((v) => Number.isFinite(v) && v >= MIN)) return 'Model size must be more than zero';
    if (r.size.some((v) => v > MAX)) return 'The model is too big';
  }
  if (r.angle !== undefined && !Number.isFinite(r.angle)) return 'Rotation is not a number';
  for (const v of [r.x, r.y]) if (v !== undefined && !(Math.abs(v) <= MAX * 10)) return 'Position is not a number';
  if (r.depth !== undefined && !(Number.isFinite(r.depth) && r.depth >= 0 && r.depth <= MAX)) return 'Top depth can’t be less than zero';
  return null;
}

export function applyReliefCommand(doc: BilldDocument, cmd: ReliefCommand): Result {
  const list = doc.reliefs ?? [];
  switch (cmd.type) {
    case 'addRelief': {
      const err = checkRelief(cmd.relief);
      if (err) return { ok: false, error: err };
      const base = cmd.relief.name.trim();
      let name = base;
      for (let n = 2; list.some((r) => r.name === name); n++) name = `${base} ${n}`;
      return { ok: true, doc: { ...doc, reliefs: [...list, { ...cmd.relief, name, id: `R${doc.nextId}` }], nextId: doc.nextId + 1 } };
    }
    case 'updateRelief': {
      const r = list.find((x) => x.id === cmd.id);
      if (!r) return { ok: false, error: 'That model is gone' };
      const err = checkRelief(cmd.patch);
      if (err) return { ok: false, error: err };
      const next = { ...r, ...cmd.patch, name: (cmd.patch.name ?? r.name).trim() };
      return { ok: true, doc: { ...doc, reliefs: list.map((x) => (x.id === r.id ? next : x)) } };
    }
    case 'deleteRelief': {
      if (!list.some((x) => x.id === cmd.id)) return { ok: false, error: 'That model is gone' };
      const left = list.filter((x) => x.id !== cmd.id);
      const { reliefs: _gone, ...rest } = doc;
      void _gone;
      return { ok: true, doc: left.length ? { ...rest, reliefs: left } : rest };
    }
  }
}
