// Puts parts from Fusion into the job as one undo step: each part an Extrude
// with its pockets, parts of one thickness and material together, on stock of
// that thickness once its size is entered.

import type { Vec } from '../core/geometry';
import { applyCommand, type Command } from '../core/commands';
import { checkBoardName, activeBoard } from '../core/boardCommands';
import type { BilldDocument, Profile, Stock } from '../core/model';
import { boundsOf, resolveCurve } from '../core/sketchQuery';
import { formatLength, type Units } from '../core/units';
import { BOARD_GAP, boardSpans } from '../cam/boards';
import { stockRect } from '../cam/stock';
import { convert, polyline, tidy, toCommand, type Curve } from './curves';
import { flatten, type Area, type FlatPart } from './flatten';
import type { FusionFile } from './read';

export interface ImportPart {
  readonly key: string;
  /** Its name in the job: letters, numbers and spaces, so equations can use it. */
  readonly name: string;
  readonly part: FlatPart;
}

/** Parts that can be cut from the same stock. */
export interface ImportGroup {
  readonly key: string;
  readonly thickness: number;
  readonly material: string;
  readonly parts: readonly ImportPart[];
}

export interface FusionImport {
  readonly name: string;
  readonly groups: readonly ImportGroup[];
  readonly sketches: readonly { readonly key: string; readonly name: string; readonly curves: readonly Curve[] }[];
  readonly refused: readonly { readonly name: string; readonly reason: string }[];
}

/** Names that equations take for the same one. */
const same = (name: string) => name.replace(/\s+/g, '').toLowerCase();

function plainName(name: string): string {
  const s = name.normalize('NFKD').replace(/[^A-Za-z0-9_]+/g, ' ').trim();
  return !s ? 'Part' : /^\d/.test(s) ? `Part ${s}` : s;
}

/** Each name once: several parts called the same are numbered from 1. */
function uniqueNames(names: readonly string[], taken: ReadonlySet<string>): string[] {
  const used = new Set(taken);
  const count = new Map<string, number>();
  for (const n of names) count.set(same(n), (count.get(same(n)) ?? 0) + 1);
  // Names that need no number keep theirs, whatever the numbered ones come to.
  for (const n of names) if (count.get(same(n)) === 1 && !taken.has(same(n))) used.add(same(n));
  return names.map((n) => {
    if (count.get(same(n)) === 1 && !taken.has(same(n))) return n;
    for (let i = 1; ; i++) {
      const out = `${n} ${i}`;
      if (used.has(same(out))) continue;
      used.add(same(out));
      return out;
    }
  });
}

/** Work out every part in the file. `doc` is the job it will go into, for names already used there. */
export function readImport(file: FusionFile, doc: BilldDocument): FusionImport {
  const refused = [...file.skipped];
  const found: { name: string; material: string; part: FlatPart }[] = [];
  for (const b of file.bodies) {
    const name = !b.component ? b.name : b.only ? b.component : `${b.component} ${b.name}`;
    const part = flatten(b);
    if (typeof part === 'string') refused.push({ name, reason: part });
    else found.push({ name: plainName(name), material: b.material, part });
  }
  // Fusion calls everything Steel until told otherwise, so a material only matters where there are several.
  if (new Set(found.map((f) => f.material)).size === 1) for (const f of found) f.material = '';
  const names = uniqueNames(found.map((f) => f.name), new Set(['stock', ...[...doc.steps, ...doc.variables].map((s) => same(s.name))]));
  const groups = new Map<string, ImportGroup & { parts: ImportPart[] }>();
  found.forEach((f, i) => {
    // Parts modelled a hair apart are the same board.
    const key = `${f.part.thickness.toFixed(2)}|${f.material}`;
    const g = groups.get(key) ?? { key, thickness: f.part.thickness, material: f.material, parts: [] };
    g.parts.push({ key: String(i), name: names[i]!, part: f.part });
    groups.set(key, g);
  });
  const sketches = file.sketches.flatMap((s, i) => {
    const curves = tidy(s.curves.flatMap(convert));
    if (curves.length) return [{ key: `s${i}`, name: s.name, curves }];
    refused.push({ name: s.name, reason: 'Nothing is drawn in it' });
    return [];
  });
  return { name: file.name, groups: [...groups.values()].sort((a, b) => b.thickness - a.thickness), sketches, refused };
}

export const groupName = (g: Pick<ImportGroup, 'thickness' | 'material'>, units: Units) => [formatLength(g.thickness, units), g.material].filter(Boolean).join(' ');

export interface Sheet {
  readonly width: number;
  readonly length: number;
}

export interface Spacing {
  readonly gap: number;
  readonly edge: number;
}

interface Spot {
  readonly part: ImportPart;
  readonly sheet: number;
  readonly turned: boolean;
  /** Corner of the part's box, from the corner of its sheet. */
  readonly x: number;
  readonly y: number;
}

const HAIR = 1e-6;

/** Parts in simple rows, biggest first, or the name of one that doesn't fit. Nest packs them tighter. */
export function layOut(parts: readonly ImportPart[], sheet: Sheet, { gap, edge }: Spacing): { sheets: number; spots: Spot[] } | string {
  const [w, l] = [sheet.width - 2 * edge, sheet.length - 2 * edge];
  const todo = parts.map((part) => {
    // Long way along the sheet's length, else across.
    const tall = part.part.length >= part.part.width;
    const [short, long] = [Math.min(part.part.width, part.part.length), Math.max(part.part.width, part.part.length)];
    if (short <= w + HAIR && long <= l + HAIR) return { part, turned: !tall, w: short, l: long };
    return long <= w + HAIR && short <= l + HAIR ? { part, turned: tall, w: long, l: short } : { part, turned: false, w: Infinity, l: 0 };
  });
  const big = todo.find((p) => p.w === Infinity);
  if (big) return big.part.name;
  todo.sort((a, b) => b.l - a.l);
  const rows: { sheet: number; y: number; l: number; used: number }[] = [];
  const spots = todo.map((p): Spot => {
    let row = rows.find((r) => p.l <= r.l + HAIR && r.used + p.w <= w + HAIR);
    if (!row) {
      const last = rows[rows.length - 1];
      const y = last ? last.y + last.l + gap : 0;
      const fits = last && y + p.l <= l + HAIR;
      row = { sheet: last ? last.sheet + (fits ? 0 : 1) : 0, y: fits ? y : 0, l: p.l, used: 0 };
      rows.push(row);
    }
    const x = row.used;
    row.used += p.w + gap;
    return { part: p.part, sheet: row.sheet, turned: p.turned, x: edge + x, y: edge + row.y };
  });
  return { sheets: rows.length ? rows[rows.length - 1]!.sheet + 1 : 0, spots };
}

export interface ImportChoice {
  /** Keys of the parts and sketches to bring in. */
  readonly picked: ReadonlySet<string>;
  /** Stock size by group key; a group without one arrives with no stock. */
  readonly sheets: Readonly<Record<string, Sheet>>;
  readonly spacing: Spacing;
  /** Zero, safe height, end position and material for new stock. */
  readonly stock: Pick<Stock, 'zZero' | 'xyZero' | 'safeZ' | 'endAt' | 'material'>;
}

/** Right of everything in the job. */
function freeX(doc: BilldDocument): number {
  const ends = boardSpans(doc).map((s) => s.box.maxX);
  const drawn = boundsOf(Object.values(doc.sketch.curves).map((c) => resolveCurve(doc.sketch, c)));
  if (drawn) ends.push(drawn.maxX);
  if (doc.stock && !doc.boards) {
    const r = stockRect(doc, doc.stock);
    if (typeof r !== 'string') ends.push(r.maxX + (doc.sheets ? (doc.sheets.count - 1) * doc.sheets.pitch : 0));
  }
  return ends.length ? Math.max(...ends) + BOARD_GAP : 0;
}

/** The one command that brings the picked parts and sketches in, or why it can't. */
export function importCommand(doc: BilldDocument, from: FusionImport, choice: ImportChoice): Command | string {
  let now = doc;
  const commands: Command[] = [];
  // Run each command as it is made: the next ones need the ids it gave out.
  const run = (cmd: Command) => {
    const r = applyCommand(now, cmd);
    if (!r.ok) throw new Error(r.error);
    now = r.doc;
    commands.push(cmd);
  };
  /** Draw on a new layer; gives the ids of the new curves in order. */
  const draw = (layerName: string, sets: readonly { curves: readonly Curve[]; move: (p: Vec) => Vec }[]): string[] => {
    const before = Object.keys(now.sketch.curves).length;
    const points: { x: number; y: number }[] = [];
    const curves = sets.flatMap(({ curves, move }) => {
      const c = toCommand(curves, move);
      const at = points.length;
      points.push(...(c.points as { x: number; y: number }[]));
      return c.curves.map((k): (typeof c.curves)[number] => {
        switch (k.kind) {
          case 'line':
            return { ...k, a: k.a + at, b: k.b + at };
          case 'arc':
            return { ...k, center: k.center + at, start: k.start + at, end: k.end + at };
          case 'circle':
            return { ...k, center: k.center + at };
          case 'bezier':
            return { ...k, a: k.a + at, c1: k.c1 + at, c2: k.c2 + at, b: k.b + at };
        }
      });
    });
    run({ type: 'importSketch', layerName, points, curves });
    return Object.keys(now.sketch.curves).slice(before);
  };

  try {
    // The job's very first stock only becomes a named board once there is a second.
    let waiting: string | null = null;
    let open: string | null = null;
    for (const g of from.groups) {
      const parts = g.parts.filter((p) => choice.picked.has(p.key));
      if (parts.length === 0) continue;
      const name = groupName(g, doc.units);
      const sheet = choice.sheets[g.key];
      const longest = Math.max(...parts.map((p) => Math.max(p.part.width, p.part.length)));
      const laid = layOut(parts, sheet ?? { width: Math.max(2438.4, longest), length: 1e9 }, sheet ? choice.spacing : { ...choice.spacing, edge: 0 });
      if (typeof laid === 'string') return `${laid} doesn’t fit the ${name} stock`;
      const x0 = freeX(now);
      const pitch = sheet ? sheet.width + BOARD_GAP : 0;
      const ids = draw(name, laid.spots.map((s) => {
        const [ox, oy] = [x0 + s.sheet * pitch + s.x, s.y];
        const { length } = s.part.part;
        return { curves: s.part.part.curves, move: ([x, y]: Vec): Vec => (s.turned ? [ox + length - y, oy + x] : [ox + x, oy + y]) };
      }));

      let at = 0;
      for (const { part: { name, part } } of laid.spots) {
        const own = ids.slice(at, (at += part.curves.length));
        const key = (loop: readonly number[]) => loop.map((i) => own[i]!).sort().join(',');
        const profile = (a: Area): Profile => (a.holes.length ? { kind: 'area', key: key(a.outer), holes: a.holes.map(key) } : { kind: 'shape', key: key(a.outer) });
        const step = (cmd: Extract<Command, { type: 'addStep' }>, stepName: string) => {
          run(cmd);
          const taken = new Set([...now.steps, ...now.variables].map((s) => same(s.name)));
          let free = stepName;
          for (let n = 2; taken.has(same(free)); n++) free = `${stepName}_${n}`;
          run({ type: 'renameStep', id: now.steps[now.steps.length - 1]!.id, name: free });
        };
        step({ type: 'addStep', kind: 'extrude', profiles: part.body.map(profile), start: { kind: 'sketch' }, go: { kind: 'distance', d: g.thickness } }, name);
        part.pockets.forEach(({ depth, areas }, i) => step({ type: 'addStep', kind: 'cut', profiles: areas.map(profile), start: { kind: 'top' }, go: { kind: 'distance', d: depth } }, `${name} Pocket${i + 1}`));
      }

      if (!sheet) continue;
      const box = { minX: x0, minY: 0, maxX: x0 + sheet.width, maxY: sheet.length };
      // Only these carry over: a size from equations, or a second side, belongs to the other stock.
      const { zZero, xyZero, safeZ, endAt, material } = choice.stock;
      const stock: Stock = { zZero, xyZero: xyZero.kind === 'anchor' ? xyZero : { kind: 'anchor', fx: 0, fy: 0 }, safeZ, ...(endAt ? { endAt } : {}), material, size: { kind: 'box', ...box }, thickness: { kind: 'custom', t: g.thickness }, modelAt: 'top' };
      const names = [...(now.boards ?? (now.stock ? [{ id: '', name: 'Stock 1', setup: null }] : [])), ...(waiting ? [{ id: '-', name: waiting, setup: null }] : [])];
      let boardName = name;
      for (let n = 2; checkBoardName(names, boardName); n++) boardName = `${name} ${n}`;
      if (now.stock) {
        run({ type: 'addBoard', name: boardName, stock });
        if (waiting) {
          open = now.boards![0]!.id;
          run({ type: 'renameBoard', id: open, name: waiting });
          waiting = null;
        }
        open ??= activeBoard(now)!.id;
      } else {
        run({ type: 'setStock', stock });
        waiting = boardName;
      }
      if (laid.sheets > 1) run({ type: 'applyNest', sheets: { count: laid.sheets, pitch, active: 0, box }, moves: [{ ids, m: [1, 0, 0, 1, 0, 0], copy: false }] });
    }
    // Leave the first new stock open.
    if (open && activeBoard(now)?.id !== open) run({ type: 'setActiveBoard', id: open });

    for (const s of from.sketches) {
      if (!choice.picked.has(s.key)) continue;
      const x0 = freeX(now);
      const line = s.curves.flatMap(polyline);
      const [minX, minY] = [Math.min(...line.map((p) => p[0])), Math.min(...line.map((p) => p[1]))];
      draw(s.name, [{ curves: s.curves, move: ([x, y]) => [x - minX + x0, y - minY] }]);
    }
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return commands.length ? { type: 'batch', commands } : 'Nothing is ticked';
}
