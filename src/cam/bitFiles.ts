// Bit library files: BilldCAM's own (.billdbits, everything about each bit) and
// Fusion's tool library (.json, or .tools, which is the same JSON zipped).
// Reading only collects the bits; `addBits` puts the chosen ones in a library.
// A bit that can't be read exactly is left out with the reason, never guessed.

import { checkBit, readBit, readCutNumbers, sameShape, tidyBit } from '../core/bits';
import { checkMaterial } from '../core/camCommands';
import type { CutNumbers, Tool, ToolCut } from '../core/model';
import { MM_PER_INCH } from '../core/units';
import { freeNumber, isLastEndMill, newId, rebuilt, starterLibrary, type BitLibrary, type LibraryMaterial } from './bitLibrary';
import { unzipJson } from './unzip';

export const BITS_EXTENSION = 'billdbits';
const FORMAT = 'billdcam-bits';

export interface FoundBit {
  readonly tool: Tool;
  /** Its numbers for each material, by material id. BilldCAM files only. */
  readonly cuts: ReadonlyMap<string, CutNumbers>;
  /** Something the user should know about how it was read. */
  readonly note?: string;
}

export interface BitFile {
  readonly bits: readonly FoundBit[];
  /** The materials the numbers are for, without the numbers. */
  readonly materials: readonly LibraryMaterial[];
  readonly skipped: readonly { readonly name: string; readonly why: string }[];
}

export function writeBits(lib: BitLibrary): string {
  return JSON.stringify({ format: FORMAT, version: 1, tools: lib.tools, materials: lib.materials }, null, 2) + '\n';
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const pos = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** Read a bit file of any kind known here. A string says why it can't be read. */
export async function readBitFile(data: Uint8Array<ArrayBuffer>): Promise<BitFile | string> {
  let raw: unknown;
  try {
    // A zip starts with "PK".
    const text = data[0] === 0x50 && data[1] === 0x4b ? await unzipJson(data) : new TextDecoder().decode(data);
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return 'Not a bit library file';
  }
  if (!isObj(raw)) return 'Not a bit library file';
  if (raw.format === FORMAT) return raw.version === 1 ? readOwn(raw) : 'This file is from a newer version of BilldCAM';
  if (Array.isArray(raw.data)) return readFusion(raw.data);
  return 'Not a bit library file';
}

const badNumbers = (tool: Tool, cut: CutNumbers) =>
  checkMaterial({ id: 'x', name: 'x', pocketTool: tool.id, profileTool: tool.id, tools: [tool], cuts: [{ ...cut, toolId: tool.id }], tabWidth: 1, tabHeight: 1 });

function readOwn(raw: Record<string, unknown>): BitFile | string {
  if (!Array.isArray(raw.tools) || !Array.isArray(raw.materials)) return 'The file is damaged';
  const skipped: { name: string; why: string }[] = [];
  const materials: LibraryMaterial[] = [];
  const cuts = new Map<string, Map<string, CutNumbers>>();
  for (const m of raw.materials) {
    if (!isObj(m) || typeof m.id !== 'string' || typeof m.name !== 'string' || !m.name.trim() || !pos(m.tabWidth) || !pos(m.tabHeight) || !Array.isArray(m.cuts)) return 'The file is damaged';
    materials.push({ id: m.id, name: m.name, pocketTool: '', profileTool: '', cuts: [], tabWidth: m.tabWidth, tabHeight: m.tabHeight });
    for (const c of m.cuts) {
      const cut = isObj(c) && typeof c.toolId === 'string' ? readCutNumbers(c) : null;
      if (!cut) return 'The file is damaged';
      const id = (c as { toolId: string }).toolId;
      if (Object.keys(cut).length) cuts.set(id, (cuts.get(id) ?? new Map<string, CutNumbers>()).set(m.id, cut));
    }
  }
  const bits: FoundBit[] = [];
  const ids = new Set<string>();
  raw.tools.forEach((t, i) => {
    const name = isObj(t) && typeof t.name === 'string' ? t.name : `Bit ${i + 1}`;
    const tool = readBit(t);
    if (!tool || ids.has(tool.id) || !tool.name.trim()) return skipped.push({ name, why: 'Damaged' });
    ids.add(tool.id);
    const mine = cuts.get(tool.id) ?? new Map<string, CutNumbers>();
    const bad = badNumbers(tool, {}) ?? [...mine.values()].map((c) => badNumbers(tool, c)).find((e) => e);
    if (bad) return skipped.push({ name, why: bad });
    return bits.push({ tool, cuts: mine });
  });
  return { bits, materials, skipped };
}

/** A Fusion tool's shape as a BilldCAM one (sizes still in the file's units), or why not. */
function fusionShape(type: string, g: Record<string, unknown>): Pick<Tool, 'type' | 'diameter' | 'angle' | 'tip' | 'taper' | 'radius'> | string {
  const n = (k: string) => (typeof g[k] === 'number' && Number.isFinite(g[k]) ? g[k] : 0);
  const d = n('DC');
  const r = n('RE');
  const taper = n('TA');
  const tip = n('tip-diameter');
  if (d <= 0) return 'No diameter';
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.002 * Math.max(a, b);
  switch (type) {
    case 'flat end mill':
    case 'face mill':
    case 'bull nose end mill':
      if (taper > 0) return 'Tapered sides';
      return r > 0 ? { type: 'bullnose', diameter: d, radius: r } : { type: 'flat', diameter: d };
    case 'ball end mill':
      return { type: 'ball', diameter: d };
    case 'tapered mill': {
      // Fusion's diameter is the one at the bottom; a ball tip has a corner radius of half of it.
      if (!r || !near(2 * r, d)) return 'Tapered without a ball tip';
      const top = n('SFDM');
      if (top <= 2 * r) return 'No shank diameter';
      return { type: 'taperball', diameter: top, tip: 2 * r, taper };
    }
    case 'chamfer mill':
    case 'engrave/chamfer mill':
      if (r > 0) return 'Rounded tip';
      // Fusion's taper angle is half the included angle.
      return tip > 0 ? { type: 'flatv', diameter: d, angle: 2 * taper, tip } : { type: 'vbit', diameter: d, angle: 2 * taper };
    case 'radius mill':
      if (!near(tip + 2 * r, d)) return 'Sizes don’t add up to a round-over';
      return { type: 'roundover', diameter: d, tip, radius: r };
    case 'drill':
      return { type: 'drill', diameter: d, angle: n('SIG') };
    default:
      return `No such bit type here: ${type || 'unknown'}`;
  }
}

function readFusion(data: readonly unknown[]): BitFile {
  const bits: FoundBit[] = [];
  const skipped: { name: string; why: string }[] = [];
  const ids = new Set<string>();
  data.forEach((t, i) => {
    if (!isObj(t)) return skipped.push({ name: `Tool ${i + 1}`, why: 'Damaged' });
    // Holders share the file with the tools.
    if (t.type === 'holder') return 0;
    const text = (k: string) => (typeof t[k] === 'string' ? (t[k] as string).trim() : '');
    const name = text('description') || [text('vendor'), text('product-id')].filter(Boolean).join(' ') || `Tool ${i + 1}`;
    const skip = (why: string) => skipped.push({ name, why });
    const k = t.unit === 'inches' ? MM_PER_INCH : t.unit === 'millimeters' ? 1 : 0;
    if (!k) return skip('Unknown units');
    const g = isObj(t.geometry) ? t.geometry : {};
    const shape = fusionShape(text('type'), g);
    if (typeof shape === 'string') return skip(shape);
    const post = isObj(t['post-process']) ? t['post-process'] : {};
    const number = Number.isInteger(post.number) && (post.number as number) >= 1 && (post.number as number) <= 999 ? (post.number as number) : 0;
    // Chip load needs the real count: one that isn't there is not made up.
    const flutes = Number.isInteger(g.NOF) && (g.NOF as number) >= 1 && (g.NOF as number) <= 8 ? (g.NOF as number) : 0;
    if (!flutes) return skip('No flute count');
    const mm: Record<string, unknown> = { ...shape };
    for (const s of ['diameter', 'tip', 'radius'] as const) if (shape[s] !== undefined) mm[s] = shape[s] * k;
    const guid = text('guid') || newId();
    const notes = [text('vendor'), text('product-id')].filter(Boolean).join(' ');
    let tool = tidyBit({ ...(mm as unknown as Tool), id: `fusion-${guid}`, name, flutes, number, ...(notes && notes !== name ? { notes } : {}) });
    const bad = checkBit(tool);
    if (bad) return skip(bad);
    if (ids.has(tool.id)) tool = { ...tool, id: `fusion-${newId()}` };
    ids.add(tool.id);
    const all = isObj(t['start-values']) && Array.isArray(t['start-values'].presets) ? t['start-values'].presets.filter(isObj) : [];
    const start = all[0] ? fusionNumbers(all[0], tool, k) : {};
    const preset = typeof all[0]?.name === 'string' && all[0].name ? ` (${all[0].name})` : '';
    return bits.push({
      tool: Object.keys(start).length ? { ...tool, start } : tool,
      cuts: new Map(),
      ...(all.length > 1 ? { note: `First of ${all.length} presets${preset}` } : {}),
    });
  });
  return { bits, materials: [], skipped };
}

/** A Fusion preset's numbers: n in rpm, v_f and v_f_plunge per minute, stepdown and stepover as lengths. Zeros mean not set. */
function fusionNumbers(p: Record<string, unknown>, tool: Tool, k: number): CutNumbers {
  const stepover = pos(p.stepover) ? (p.stepover * k) / tool.diameter : 0;
  return {
    ...(pos(p.n) ? { rpm: p.n } : {}),
    ...(pos(p.v_f) ? { feed: p.v_f * k } : {}),
    ...(pos(p.v_f_plunge) ? { plunge: p.v_f_plunge * k } : {}),
    ...(pos(p.stepdown) && p['use-stepdown'] !== false ? { stepdown: p.stepdown * k } : {}),
    ...(p['use-stepover'] !== false && stepover >= 0.05 && stepover <= 0.9 ? { stepover } : {}),
  };
}

export type Match =
  /** Nothing like it in the library. */
  | { readonly kind: 'new' }
  /** The library has exactly this bit. */
  | { readonly kind: 'same'; readonly id: string }
  /** The library has it with something different; `touched` when the user has changed theirs. */
  | { readonly kind: 'differs'; readonly id: string; readonly touched: boolean };

const plain = (c: CutNumbers | undefined) => JSON.stringify(['rpm', 'feed', 'plunge', 'stepdown', 'stepover'].map((k) => Math.round((c?.[k as keyof CutNumbers] ?? 0) * 1e6)));
const cutsOf = (lib: BitLibrary, id: string) => new Map(lib.materials.map((m) => [m.id, m.cuts.find((c) => c.toolId === id)] as const));

/** The same bit in every way but its id. A file's bit with no tool number matches any. */
const sameBit = (mine: Tool, t: Tool) =>
  sameShape(mine, t) && mine.name === t.name && mine.flutes === t.flutes && (mine.number === t.number || !t.number) && (mine.notes ?? '') === (t.notes ?? '') && plain(mine.start) === plain(t.start);

export function matchBit(lib: BitLibrary, f: FoundBit): Match {
  const mine = lib.tools.find((t) => t.id === f.tool.id) ?? lib.tools.find((t) => t.name.toLowerCase() === f.tool.name.toLowerCase() && sameShape(t, f.tool));
  if (!mine) return { kind: 'new' };
  const have = cutsOf(lib, mine.id);
  const numbers = [...f.cuts].every(([m, c]) => plain(c) === plain(have.get(m)));
  if (numbers && sameBit(mine, f.tool)) return { kind: 'same', id: mine.id };
  const shipped = starterLibrary().tools.find((x) => x.id === mine.id);
  const touched = !shipped || !sameBit(mine, shipped) || [...have.values()].some((c) => c && plain(c) !== plain(undefined));
  return { kind: 'differs', id: mine.id, touched };
}

export type Choice = 'add' | 'replace';

/** Put the chosen bits (by their place in the file) in the library. `replace` takes the place of the one it matches. */
export function addBits(lib: BitLibrary, file: BitFile, choices: ReadonlyMap<number, Choice>): BitLibrary {
  let tools = [...lib.tools];
  let materials = [...lib.materials];
  file.bits.forEach((f, i) => {
    const choice = choices.get(i);
    if (!choice) return;
    const m = matchBit(lib, f);
    // The last end mill can't turn into another type, so that one is added beside it.
    const over = choice === 'replace' && m.kind === 'differs' && !(isLastEndMill({ tools, materials }, m.id) && f.tool.type !== 'flat') ? m.id : null;
    const id = over ?? (tools.some((t) => t.id === f.tool.id) ? newId() : f.tool.id);
    const named = !over && tools.some((t) => t.name === f.tool.name) ? `${f.tool.name} (imported)` : f.tool.name;
    const old = tools.find((t) => t.id === over);
    // A Fusion bit with no presets says nothing about numbers, so the ones here stay.
    const start = f.tool.start ?? (file.materials.length === 0 ? old?.start : undefined);
    const tool: Tool = { ...f.tool, id, name: named, number: f.tool.number || old?.number || freeNumber(tools), ...(start ? { start } : {}) };
    tools = over ? tools.map((t) => (t.id === over ? tool : t)) : [...tools, tool];
    for (const [mid, cut] of f.cuts) {
      if (materials.some((x) => x.id === mid)) continue;
      const own = file.materials.find((x) => x.id === mid);
      if (own && Object.keys(cut).length) materials.push(own);
    }
    // Replacing takes the file's numbers for every material the file knows.
    materials = materials.map((x) => {
      const cut = f.cuts.get(x.id);
      const fromFile = file.materials.some((y) => y.id === x.id);
      if (!cut && !(over && fromFile)) return x;
      const next: ToolCut[] = x.cuts.filter((c) => c.toolId !== id);
      return { ...x, cuts: cut ? [...next, { ...cut, toolId: id }] : next };
    });
  });
  return rebuilt(tools, materials);
}

