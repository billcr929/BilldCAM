// What a change to the drawing does to the cutting. Stock and toolpath boxes
// can hold equations that use variables and features, so an AI can reach them
// without a tool for either. How the machine moves (safe Z, feeds, speeds,
// passes) is the user's alone: a change that reaches it is refused. Stock size
// and cut depths are meant to follow the drawing, but never without saying so.

import { modelOnBoard } from '../cam/boards';
import { camValues } from '../cam/plan';
import { camModel, recognize } from '../cam/recognize';
import { resolveStock } from '../cam/stock';
import { openBoard } from '../core/boardCommands';
import { evalLength, type BoxKind, type NameLookup } from '../core/expr';
import { resolveToolpath, STOCK_BOXES, TOOLPATH_BOXES } from '../core/formulas';
import type { BilldDocument, Toolpath } from '../core/model';
import { fromMm } from '../core/units';

/** mm, or a plain number; text says why there is none. */
type Value = number | string | undefined;
interface Entry {
  /** "Safe Z of Stock" */
  readonly what: string;
  readonly kind: BoxKind;
  readonly value: Value;
}
interface Cutting {
  /** Only the user may change these. */
  readonly own: ReadonlyMap<string, Entry>;
  /** These follow the drawing. */
  readonly follows: ReadonlyMap<string, Entry>;
}

const at = (o: unknown, path: string): Value => {
  const [a, b] = path.split('.');
  const v = (o as Record<string, unknown>)[a!];
  return (b === undefined ? v : (v as Record<string, unknown> | undefined)?.[b]) as Value;
};

function cuttingOf(doc: BilldDocument): Cutting {
  const own = new Map<string, Entry>();
  const follows = new Map<string, Entry>();
  for (const board of doc.boards ?? [null]) {
    const on = board && board.setup ? openBoard(doc, board.id) : doc;
    if (!on.stock && on.toolpaths.length === 0) continue;
    const name = board?.name ?? 'Stock';
    const id = board?.id ?? '';
    const put = (to: Map<string, Entry>, of: string, key: string, label: string, kind: BoxKind, value: Value) =>
      to.set(`${id}/${of}/${key}`, { what: `${label} of ${of ? on.toolpaths.find((t) => t.id === of)!.name : name}`, kind, value });

    const model = modelOnBoard(on, camModel(on));
    const box = resolveStock(on, model);
    const stock = typeof box === 'string' ? null : box;
    if (on.stock) {
      const { safeZ, endAt, tiling } = on.stock;
      for (const [key, value] of Object.entries({ safeZ, endX: endAt?.x, endY: endAt?.y, endZ: endAt?.z })) put(own, '', key, STOCK_BOXES[key]!.label, 'length', value);
      const pins = tiling?.pins;
      for (const [label, value] of Object.entries({ 'Machine travel': tiling?.reach, 'Pin diameter': pins?.diameter, 'Pins from end': pins?.end, 'Pins from near side': pins?.near, 'Pins from far side': pins?.far, 'Pins into table': pins?.into })) put(own, '', label, label, 'length', value);
      const why = typeof box === 'string' ? box : undefined;
      put(follows, '', 'thickness', 'Thickness', 'length', stock ? stock.top - stock.bottom : why);
      put(follows, '', 'width', STOCK_BOXES.width!.label, 'length', stock ? stock.maxX - stock.minX : why);
      put(follows, '', 'length', STOCK_BOXES.length!.label, 'length', stock ? stock.maxY - stock.minY : why);
      put(follows, '', 'x', 'X zero', 'length', stock ? stock.zero.x : why);
      put(follows, '', 'y', 'Y zero', 'length', stock ? stock.zero.y : why);
    }

    const values = camValues(on, model, stock);
    // Upside down, features are found another way; the heights they come from say enough there.
    const features = stock && !on.stock?.twoSided ? new Map(recognize(on, model, stock).map((f) => [f.key, f])) : null;
    for (const t of on.toolpaths) {
      const r = resolveToolpath(on, t, values);
      for (const [key, b] of Object.entries(TOOLPATH_BOXES)) put(own, t.id, key, b.label, b.kind, typeof r === 'string' ? r : at(r, key));
      const f = features?.get(t.key);
      put(follows, t.id, 'start', 'Start depth', 'length', depth(on, t, 'start', values) ?? (f && stock ? stock.top - f.top : undefined));
      const byHand = t.shapes || t.inlay || t.clears || t.rest || t.carve;
      const found = f ? f.top - f.bottom : features && !byHand ? 'nothing to cut' : undefined;
      put(follows, t.id, 'cut', 'Cut depth', 'length', depth(on, t, 'cut', values) ?? found);
    }
    if (on.stock?.twoSided && on.toolpaths.length)
      doc.steps.forEach((s, i) => {
        const b = model.steps[i];
        for (const face of ['top', 'bottom'] as const) follows.set(`${id}/step/${s.id}/${face}`, { what: `Height cut to at the ${face} of ${s.name}`, kind: 'length', value: b?.[face] ?? undefined });
      });
  }
  return { own, follows };
}

function depth(doc: BilldDocument, t: Toolpath, which: 'start' | 'cut', values: NameLookup): Value {
  const [expr, units, plain] = which === 'start' ? [t.startDepthExpr, t.startDepthUnits, t.startDepth] : [t.cutDepthExpr, t.cutDepthUnits, t.cutDepth];
  return expr === undefined ? plain : evalLength(expr, units ?? doc.units, values);
}

const same = (a: Value, b: Value) => a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a)));

function changes(before: ReadonlyMap<string, Entry>, after: ReadonlyMap<string, Entry>, doc: BilldDocument): string[] {
  const show = (v: Value, kind: BoxKind) => {
    if (typeof v !== 'number') return v ?? 'none';
    const n = Number((kind === 'number' ? v : fromMm(v, doc.units)).toFixed(4));
    return `${n}${kind === 'number' ? '' : ` ${doc.units}${kind === 'rate' ? '/min' : ''}`}`;
  };
  const out: string[] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const [a, b] = [before.get(key), after.get(key)];
    if (!same(a?.value, b?.value)) out.push(`${(b ?? a)!.what}: ${show(a?.value, (b ?? a)!.kind)} to ${show(b?.value, (b ?? a)!.kind)}`);
  }
  return out;
}

export interface CuttingChange {
  /** Changes only the user may make. */
  readonly own: readonly string[];
  /** Stock sizes and depths that followed the drawing. */
  readonly follows: readonly string[];
}

/** What cutting is different in `after`, as "Safe Z of Stock: 0.5 in to 0.05 in", on every stock of the job. */
export function cuttingChange(before: BilldDocument, after: BilldDocument): CuttingChange {
  if (!before.stock && !before.boards && before.toolpaths.length === 0) return { own: [], follows: [] };
  const [a, b] = [cuttingOf(before), cuttingOf(after)];
  return { own: changes(a.own, b.own, after), follows: changes(a.follows, b.follows, after) };
}
