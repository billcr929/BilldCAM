// The fonts the Text tool can use: those installed on this PC (listed by the
// native shell), and font files the user opened, which are kept in the app's
// own storage so they are still there next time.

import type { TextSpec } from '../core/model';
import { loadTextEngine, openFonts, type FontFace as OutlineFont } from '../text/font';
import { isTauri, tauri } from './platform';

export type FontName = TextSpec['font'];

export interface FontEntry extends FontName {
  readonly weight: number;
  readonly italic: boolean;
  /** Which font in the file. */
  readonly index: number;
  /** An installed font file, or a file the user opened. */
  readonly from: { readonly path: string } | { readonly file: string };
  /** What the page calls this family, to show its name in its own letters. */
  readonly css: string;
}

export interface OpenFont {
  readonly font: OutlineFont;
  /** The styles its family comes in, light to heavy. */
  readonly styles: readonly string[];
}

// ---- Families and styles ----

const WEIGHTS: readonly (readonly [string, number])[] = [
  ['Thin', 100],
  ['Extra Light', 200],
  ['Light', 300],
  ['Regular', 400],
  ['Medium', 500],
  ['Semi Bold', 600],
  ['Bold', 700],
  ['Extra Bold', 800],
  ['Black', 900],
];
const styleName = (weight: string, italic: boolean) => (!italic ? weight : weight === 'Regular' ? 'Italic' : `${weight} Italic`);
const weightOf = (style: string, italic: boolean) => WEIGHTS.find(([name]) => styleName(name, italic) === style)?.[1];

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** One name per family, in alphabetical order. */
export function families(fonts: readonly FontEntry[]): FontEntry[] {
  const first = new Map<string, FontEntry>();
  for (const f of fonts) {
    const k = f.family.toLowerCase();
    const have = first.get(k);
    // The plainest one stands for the family.
    if (!have || plainness(f) < plainness(have)) first.set(k, f);
  }
  return [...first.values()].sort((a, b) => a.family.localeCompare(b.family));
}
const plainness = (f: FontEntry) => Math.abs(f.weight - 400) + (f.italic ? 1000 : 0);

/** Tried in order for the very first text. */
const FIRST_FONTS = ['Arial', 'Segoe UI', 'Helvetica', 'DejaVu Sans'];

/** The font text starts in before any has been picked. There must be at least one. */
export function firstFont(fonts: readonly FontEntry[]): FontName {
  const all = families(fonts);
  const first = FIRST_FONTS.map((n) => all.find((f) => f.family === n)).find((f) => f) ?? all[0]!;
  return pickStyle(fonts, first.family, 'Regular');
}

/** The nearest style in another family, for when only the family is changed. */
export function pickStyle(fonts: readonly FontEntry[], family: string, like: string): FontName {
  const own = fonts.filter((f) => same(f.family, family));
  const hit = own.find((f) => f.style === like) ?? own.sort((a, b) => plainness(a) - plainness(b))[0];
  return { family: hit?.family ?? family, style: hit?.style ?? like };
}

/** Open a font by name. Null when it isn't on this PC. Throws a message fit to show when it can't be used. */
export async function openFont(fonts: readonly FontEntry[], name: FontName, read = openEntry): Promise<OpenFont | null> {
  const own = fonts.filter((f) => same(f.family, name.family));
  const exact = own.find((f) => f.style === name.style);
  // One file can hold every weight of a family; its other weights aren't in the list.
  for (const entry of exact ? [exact] : own) {
    const font = await read(entry);
    const axis = font.axes.find((a) => a.tag === 'wght');
    const wght = weightOf(name.style, entry.italic);
    const inRange = (w: number) => axis !== undefined && w >= axis.min && w <= axis.max;
    if (!exact && (wght === undefined || !inRange(wght))) continue;
    const styles = new Map(own.map((f) => [f.style, f.weight + (f.italic ? 0.5 : 0)]));
    if (axis) for (const [label, w] of WEIGHTS) if (inRange(w)) styles.set(styleName(label, entry.italic), w + (entry.italic ? 0.5 : 0));
    return {
      font: wght !== undefined && inRange(wght) && wght !== font.weight ? font.withAxes({ wght }) : font,
      styles: [...styles].sort((a, b) => a[1] - b[1]).map(([s]) => s),
    };
  }
  return null;
}

// ---- Files ----

/** Fonts opened so far, newest last. A few are kept: a font with every Chinese character is 20 MB. */
const opened = new Map<string, Promise<OutlineFont>>();

function openEntry(entry: FontEntry): Promise<OutlineFont> {
  const key = `${JSON.stringify(entry.from)} ${entry.index}`;
  const known = opened.get(key);
  opened.delete(key);
  const font = known ?? readEntry(entry);
  opened.set(key, font);
  font.catch(() => opened.delete(key)); // let the next try read it again
  if (opened.size > 8) opened.delete(opened.keys().next().value!);
  return font;
}

async function readEntry(entry: FontEntry): Promise<OutlineFont> {
  const from = entry.from;
  let data: ArrayBuffer | undefined;
  if ('path' in from) {
    const { invoke } = await tauri();
    data = await invoke<ArrayBuffer>('read_font', { path: from.path });
  } else data = added.get(from.file) ?? (await storedFiles()).get(from.file);
  if (!data) throw new Error('That font file is gone; open it again');
  await loadTextEngine();
  return openFonts(new Uint8Array(data), entry.index)[0]!;
}

/** Every font there is to pick from. A file the user opened wins over an installed font of the same name. */
export async function listFonts(): Promise<FontEntry[]> {
  const [own, installed] = await Promise.all([ownFonts(), installedFonts()]);
  const names = new Set(own.map((f) => `${f.family}\n${f.style}`.toLowerCase()));
  return [...own, ...installed.filter((f) => !names.has(`${f.family}\n${f.style}`.toLowerCase()))];
}

async function installedFonts(): Promise<FontEntry[]> {
  if (!isTauri()) return [];
  const { invoke } = await tauri();
  type Installed = FontName & { weight: number; italic: boolean; path: string; index: number };
  const fonts = await invoke<Installed[]>('list_fonts');
  return fonts.map(({ path, ...f }) => ({ ...f, from: { path }, css: f.family }));
}

/** Font files opened by the user, by name, in case this computer won't store them. */
const added = new Map<string, ArrayBuffer>();

async function ownFonts(): Promise<FontEntry[]> {
  const files = new Map([...(await storedFiles()), ...added]);
  const lists = await Promise.all([...files].map(([name, data]) => describeFile(name, data).catch(() => [])));
  return lists.flat();
}

/** Add a font file to the list and keep it. Returns its fonts, or throws a message fit to show. */
export async function addFontFile(file: File): Promise<FontEntry[]> {
  const data = await file.arrayBuffer();
  const fonts = await describeFile(file.name, data);
  added.set(file.name, data);
  for (const key of opened.keys()) if (key.startsWith(JSON.stringify({ file: file.name }))) opened.delete(key);
  await store('readwrite', (s) => s.put(data, file.name)).catch(() => undefined);
  return fonts;
}

async function describeFile(file: string, data: ArrayBuffer): Promise<FontEntry[]> {
  await loadTextEngine();
  const css = `billdcam ${file}`;
  if (![...document.fonts].some((f) => f.family.replace(/^"|"$/g, '') === css)) {
    // Only for showing the name in the list, so a file the page can't show still works.
    const face = await new FontFace(css, data).load().catch(() => null);
    if (face) document.fonts.add(face);
  }
  const bytes = new Uint8Array(data);
  const out: FontEntry[] = [];
  for (let index = 0; index < collectionSize(bytes); index++) {
    let f: OutlineFont;
    try {
      f = openFonts(bytes, index)[0]!;
    } catch (e) {
      if (index === 0 && collectionSize(bytes) === 1) throw e;
      continue;
    }
    out.push({ family: f.family, style: f.style, weight: f.weight, italic: f.italic, index, from: { file }, css });
  }
  return out;
}

const collectionSize = (d: Uint8Array) => (d.length >= 12 && String.fromCharCode(...d.subarray(0, 4)) === 'ttcf' ? Math.min(256, new DataView(d.buffer, d.byteOffset).getUint32(8)) : 1);

// ---- Storage ----

async function storedFiles(): Promise<Map<string, ArrayBuffer>> {
  try {
    const [names, files] = await Promise.all([store('readonly', (s) => s.getAllKeys()), store('readonly', (s) => s.getAll())]);
    return new Map(names.map((n, i) => [String(n), files[i] as ArrayBuffer]));
  } catch {
    return new Map();
  }
}

let database: Promise<IDBDatabase> | null = null;

async function store<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('billdcam.fonts', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('files');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  const db = await database;
  return new Promise((resolve, reject) => {
    const req = run(db.transaction('files', mode).objectStore('files'));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
