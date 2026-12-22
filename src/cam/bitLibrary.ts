// The bit library: one list of bits shared by every job, with the user's own
// cutting numbers for each bit in each material. It is kept on the computer
// (src/ui/library.ts). A job carries its own copy of the bits, so an old job
// cuts the same after the library changes; `jobMaterial` is the one place that
// decides what a library change does to the open job.

import type { CutNumbers, Material, Tool, ToolCut, ToolType } from '../core/model';
import { checkMaterial } from '../core/camCommands';
import { MM_PER_INCH } from '../core/units';
import { MATERIALS } from './materials';

/** A material's own settings and numbers; the bits themselves are in the library's list. */
export type LibraryMaterial = Omit<Material, 'tools'>;

export interface BitLibrary {
  readonly tools: readonly Tool[];
  readonly materials: readonly LibraryMaterial[];
}

export type CutKey = keyof CutNumbers;
export type BitPatch = Partial<Omit<Tool, 'id'>>;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const newId = () => `bit-${crypto.randomUUID()}`;
const strip = ({ tools: _tools, ...m }: Material): LibraryMaterial => m;

/** What a new user starts with: common bits with starting values, and materials with no numbers. */
export function starterLibrary(): BitLibrary {
  return { tools: MATERIALS[0]!.tools, materials: MATERIALS.map(strip) };
}

const flats = (tools: readonly Tool[]) => tools.filter((t) => t.type === 'flat');

/**
 * A material must name end mills it has for new pockets and profiles; where it
 * doesn't, the end mill nearest 1/4" takes over.
 */
function withDefaults<M extends LibraryMaterial>(m: M, tools: readonly Tool[]): M {
  const ends = flats(tools);
  const off = (t: Tool) => Math.abs(t.diameter - 0.25 * MM_PER_INCH);
  const fallback = [...ends].sort((a, b) => off(a) - off(b))[0];
  if (!fallback) return m;
  const ok = (id: string) => ends.some((t) => t.id === id);
  if (ok(m.pocketTool) && ok(m.profileTool)) return m;
  return { ...m, pocketTool: ok(m.pocketTool) ? m.pocketTool : fallback.id, profileTool: ok(m.profileTool) ? m.profileTool : fallback.id };
}

const rebuilt = (tools: readonly Tool[], materials: readonly LibraryMaterial[]): BitLibrary => ({ tools, materials: materials.map((m) => withDefaults(m, tools)) });

/** One material with every bit in the library, as a job's stock setup takes it. */
export function materialFrom(lib: BitLibrary, id: string): Material | null {
  const m = lib.materials.find((x) => x.id === id);
  return m ? { ...m, tools: lib.tools } : null;
}

export function cutOf(m: Pick<Material, 'cuts'> | undefined, toolId: string): ToolCut {
  return m?.cuts.find((c) => c.toolId === toolId) ?? { toolId };
}

/** Whether a bit still needs numbers before it can cut. Stepover only matters for pockets. */
export function needsNumbers(t: Tool, cut: CutNumbers): boolean {
  const c = { ...t.start, ...cut };
  return !(c.rpm && c.feed && c.plunge && c.stepdown);
}

/** Set one of a bit's starting values, or clear it with undefined. */
export function setStart(lib: BitLibrary, toolId: string, key: CutKey, value: number | undefined): BitLibrary {
  return {
    ...lib,
    tools: lib.tools.map((t) => {
      if (t.id !== toolId) return t;
      const { start, ...rest } = t;
      const { [key]: _old, ...others } = start ?? {};
      const next: CutNumbers = value === undefined ? others : { ...others, [key]: value };
      return Object.keys(next).length ? { ...rest, start: next } : rest;
    }),
  };
}

/** The lowest tool number no bit in the library uses. */
export function freeNumber(tools: readonly Tool[]): number {
  const used = new Set(tools.map((t) => t.number));
  let n = 1;
  while (used.has(n)) n++;
  return n;
}

const NEW_NAMES: Record<ToolType, string> = { flat: 'New end mill', ball: 'New ball nose', vbit: 'New V-bit' };

export function addBit(lib: BitLibrary, type: ToolType): { lib: BitLibrary; id: string } {
  const t: Tool = { id: newId(), name: NEW_NAMES[type], type, diameter: 0.25 * MM_PER_INCH, flutes: 2, number: freeNumber(lib.tools), ...(type === 'vbit' ? { angle: 60 } : {}) };
  return { lib: rebuilt([...lib.tools, t], lib.materials), id: t.id };
}

/** A copy of a bit, with its numbers in every material and a tool number of its own. */
export function copyBit(lib: BitLibrary, id: string): { lib: BitLibrary; id: string } {
  const src = lib.tools.find((t) => t.id === id);
  if (!src) return { lib, id };
  const t: Tool = { ...src, id: newId(), name: `${src.name} copy`, number: freeNumber(lib.tools) };
  const materials = lib.materials.map((m) => {
    const c = m.cuts.find((x) => x.toolId === id);
    return c ? { ...m, cuts: [...m.cuts, { ...c, toolId: t.id }] } : m;
  });
  return { lib: { tools: [...lib.tools, t], materials }, id: t.id };
}

/** True when this is the only end mill left: the materials need one to start pockets and profiles with. */
export function isLastEndMill(lib: BitLibrary, id: string): boolean {
  const ends = flats(lib.tools);
  return ends.length === 1 && ends[0]!.id === id;
}

export function updateBit(lib: BitLibrary, id: string, patch: BitPatch): BitLibrary {
  if (patch.type && patch.type !== 'flat' && isLastEndMill(lib, id)) return lib;
  const tools = lib.tools.map((t) => {
    if (t.id !== id) return t;
    const { angle, notes, ...rest } = { ...t, ...patch };
    // Only V-bits have an angle, and empty notes are left out.
    return { ...rest, ...(rest.type === 'vbit' ? { angle: angle ?? 60 } : {}), ...(notes?.trim() ? { notes: notes.trim() } : {}) };
  });
  return rebuilt(tools, lib.materials);
}

export function removeBit(lib: BitLibrary, id: string): BitLibrary {
  if (isLastEndMill(lib, id)) return lib;
  return rebuilt(
    lib.tools.filter((t) => t.id !== id),
    lib.materials.map((m) => ({ ...m, cuts: m.cuts.filter((c) => c.toolId !== id) })),
  );
}

/** Set one cutting number, or clear it with undefined. */
export function setCut(lib: BitLibrary, materialId: string, toolId: string, key: CutKey, value: number | undefined): BitLibrary {
  return {
    ...lib,
    materials: lib.materials.map((m) => {
      if (m.id !== materialId) return m;
      const { [key]: _old, ...rest } = cutOf(m, toolId);
      return { ...m, cuts: [...m.cuts.filter((c) => c.toolId !== toolId), value === undefined ? rest : { ...rest, [key]: value }] };
    }),
  };
}

const sameShape = (a: Tool, b: Tool) => a.type === b.type && Math.abs(a.diameter - b.diameter) < 1e-6 && (a.type !== 'vbit' || a.angle === b.angle);

/**
 * Keep a job's bit, and its numbers for the job's material, in the library.
 * Null when the library already uses that id for a bit of another shape (a job
 * from another computer): its numbers must not land on the wrong bit.
 */
export function keepBit(lib: BitLibrary, job: Material, toolId: string): BitLibrary | null {
  const t = job.tools.find((x) => x.id === toolId);
  if (!t) return null;
  const have = lib.tools.find((x) => x.id === toolId);
  if (have && !sameShape(have, t)) return null;
  const tools = have ? lib.tools : [...lib.tools, t];
  const cut = job.cuts.find((c) => c.toolId === toolId);
  const known = lib.materials.some((m) => m.id === job.id);
  const materials = known ? lib.materials : [...lib.materials, { ...strip(job), cuts: [] }];
  return rebuilt(
    tools,
    materials.map((m) => (m.id === job.id && cut ? { ...m, cuts: [...m.cuts.filter((c) => c.toolId !== toolId), cut] } : m)),
  );
}

/** The job's bits the library doesn't have. */
export function jobOnlyBits(lib: BitLibrary, job: Material): Tool[] {
  const ids = new Set(lib.tools.map((t) => t.id));
  return job.tools.filter((t) => !ids.has(t.id));
}

/**
 * The job's material after the library changed from `before` to `after`.
 * Only what the user changed reaches the job: new bits, and bits or numbers
 * edited just now. Everything else in the job stays as saved with it, and a bit
 * a toolpath uses is never taken away. `picked` is a bit chosen from the
 * library for a toolpath, which comes with the library's numbers as shown.
 */
export function jobMaterial(job: Material, before: BitLibrary, after: BitLibrary, inUse: ReadonlySet<string>, picked?: string): Material {
  const old = new Map(before.tools.map((t) => [t.id, t]));
  const mine = new Map(job.tools.map((t) => [t.id, t]));
  const kept = new Set(after.tools.map((t) => t.id));
  const oldCuts = before.materials.find((m) => m.id === job.id);
  const newCuts = after.materials.find((m) => m.id === job.id);
  const tools: Tool[] = job.tools.filter((t) => !kept.has(t.id) && (inUse.has(t.id) || !old.has(t.id)));
  const cuts: ToolCut[] = job.cuts.filter((c) => tools.some((t) => t.id === c.toolId));
  for (const t of after.tools) {
    const own = mine.get(t.id);
    const fresh = !own || t.id === picked;
    tools.push(fresh || !same(old.get(t.id), t) ? t : own);
    const now = newCuts?.cuts.find((c) => c.toolId === t.id);
    const changed = !same(cutOf(oldCuts, t.id), cutOf(newCuts, t.id));
    const cut = newCuts && (fresh || changed) ? now : job.cuts.find((c) => c.toolId === t.id);
    if (cut) cuts.push(cut);
  }
  // Keep the job's own order, so a change elsewhere doesn't look like a change here.
  const place = new Map(job.tools.map((t, i) => [t.id, i]));
  const cutPlace = new Map(job.cuts.map((c, i) => [c.toolId, i]));
  tools.sort((a, b) => (place.get(a.id) ?? Infinity) - (place.get(b.id) ?? Infinity) || 0);
  cuts.sort((a, b) => (cutPlace.get(a.toolId) ?? Infinity) - (cutPlace.get(b.toolId) ?? Infinity) || 0);
  return withDefaults({ ...job, tools, cuts }, tools);
}

/** Another material for a job, still holding any bit its toolpaths use that the library doesn't have. */
export function switchMaterial(lib: BitLibrary, job: Material, id: string, inUse: ReadonlySet<string>): Material {
  const next = materialFrom(lib, id);
  if (!next) return job;
  return { ...next, tools: [...next.tools, ...jobOnlyBits(lib, job).filter((t) => inUse.has(t.id))] };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const TYPES: readonly unknown[] = ['flat', 'ball', 'vbit'];

function goodTool(t: unknown): t is Tool {
  return (
    isObj(t) &&
    typeof t.id === 'string' &&
    typeof t.name === 'string' &&
    TYPES.includes(t.type) &&
    Number.isFinite(t.diameter) &&
    Number.isFinite(t.flutes) &&
    Number.isFinite(t.number) &&
    (t.angle === undefined || Number.isFinite(t.angle)) &&
    (t.notes === undefined || typeof t.notes === 'string') &&
    (t.start === undefined || isObj(t.start))
  );
}

function goodMaterial(m: unknown, tools: readonly Tool[]): m is LibraryMaterial {
  if (!isObj(m) || typeof m.id !== 'string' || typeof m.name !== 'string' || !Array.isArray(m.cuts) || !m.cuts.every(isObj)) return false;
  return checkMaterial({ ...(m as unknown as LibraryMaterial), tools }) === null;
}

/** A saved library, or null when it is damaged. */
export function readLibrary(raw: unknown): BitLibrary | null {
  if (!isObj(raw) || !Array.isArray(raw.tools) || !Array.isArray(raw.materials) || raw.materials.length === 0) return null;
  const tools: unknown[] = raw.tools;
  if (!tools.every(goodTool)) return null;
  const materials: unknown[] = raw.materials;
  if (!materials.every((m) => goodMaterial(m, tools))) return null;
  return { tools, materials: materials as LibraryMaterial[] };
}

/**
 * Before the library, each material kept a bit list of its own. Join them into
 * one: the same bit in two materials becomes one bit with two sets of numbers;
 * different bits that happened to share an id both stay. The bits BilldCAM has
 * started to ship since are added.
 */
export function fromMaterials(raw: unknown): BitLibrary | null {
  if (!Array.isArray(raw)) return null;
  const saved = raw.filter((m): m is Material => isObj(m) && Array.isArray(m.tools) && m.tools.every(goodTool) && goodMaterial(m, m.tools));
  if (saved.length === 0) return null;
  const starter = starterLibrary();
  // The two bits shipped back then, which had no starting values.
  const old = starter.tools.filter((t) => t.id === 'em250' || t.id === 'em125').map(({ start: _start, ...t }) => t);
  const tools: Tool[] = [];
  const materials = saved.map((m): LibraryMaterial => {
    const ids = new Map<string, string>();
    for (const t of m.tools) {
      const twin = tools.find((x) => sameShape(x, t) && x.name === t.name && x.flutes === t.flutes && x.number === t.number);
      if (twin) {
        ids.set(t.id, twin.id);
        continue;
      }
      const clash = tools.some((x) => x.id === t.id);
      // An untouched starter bit next to an edited one is that same bit.
      if (clash && old.some((s) => same(s, t)) && !m.cuts.some((c) => c.toolId === t.id)) {
        ids.set(t.id, t.id);
        continue;
      }
      const id = clash ? newId() : t.id;
      ids.set(t.id, id);
      tools.push({ ...t, id });
    }
    return {
      ...strip(m),
      pocketTool: ids.get(m.pocketTool)!,
      profileTool: ids.get(m.profileTool)!,
      cuts: m.cuts.map((c) => ({ ...c, toolId: ids.get(c.toolId)! })),
    };
  });
  tools.forEach((t, i) => {
    const s = starter.tools.find((x) => x.id === t.id);
    if (s && !t.start && sameShape(s, t) && s.flutes === t.flutes) tools[i] = { ...t, start: s.start };
  });
  for (const t of starter.tools) {
    if (old.some((o) => o.id === t.id)) continue;
    tools.push(tools.some((x) => x.number === t.number) ? { ...t, number: freeNumber([...tools, ...starter.tools]) } : t);
  }
  const known = new Set(materials.map((m) => m.id));
  return rebuilt(tools, [...materials, ...starter.materials.filter((m) => !known.has(m.id))]);
}
