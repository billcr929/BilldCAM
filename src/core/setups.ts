// The stock setups of a job: the open one, which is the document's own stock,
// sheets and toolpaths, and the ones parked in `doc.boards`. An edit to the
// drawing or a variable has to reach them all, not only the one on screen.

import type { Box } from './geometry';
import type { BilldDocument, Sheets, Stock, Toolpath } from './model';
import { loopTable } from './areas';
import { pointsBox } from './intersect';

export interface SetupChange {
  /** `name` is what the user calls the stock. */
  readonly stock?: (stock: Stock, name: string) => Stock;
  /** `on` is where the stock lies, with all its sheets; null in a job with only the one, or when that can't be worked out. */
  readonly toolpaths?: (toolpaths: readonly Toolpath[], on: Box | null) => readonly Toolpath[];
}

function placeOf(doc: BilldDocument, stock: Stock | null, sheets: Sheets | undefined): Box | null {
  const s = stock?.size;
  if (!s) return null;
  const loop = s.kind === 'shape' ? loopTable(doc).get(s.key) : undefined;
  if (s.kind === 'shape' && !loop) return null;
  const box = s.kind === 'box' ? s : pointsBox(loop!.polygon);
  const m = s.kind === 'shape' ? s.margin : 0;
  return { minX: box.minX - m, minY: box.minY - m, maxX: box.maxX + m + (sheets ? (sheets.count - 1) * sheets.pitch : 0), maxY: box.maxY + m };
}

/** The job with a change made to every setup in it; the same document when nothing changed. */
export function changeSetups(doc: BilldDocument, change: SetupChange): BilldDocument {
  const { stock: onStock = (s) => s, toolpaths: onToolpaths = (t) => t } = change;
  const stock = doc.stock && onStock(doc.stock, doc.boards?.find((b) => b.setup === null)?.name ?? 'Stock');
  const toolpaths = onToolpaths(doc.toolpaths, doc.boards ? placeOf(doc, doc.stock, doc.sheets) : null);
  const boards = doc.boards?.map((b) => {
    if (!b.setup) return b;
    const s = onStock(b.setup.stock, b.name);
    const t = onToolpaths(b.setup.toolpaths, placeOf(doc, b.setup.stock, b.setup.sheets));
    return s === b.setup.stock && t === b.setup.toolpaths ? b : { ...b, setup: { ...b.setup, stock: s, toolpaths: t } };
  });
  const parked = boards?.some((b, i) => b !== doc.boards![i]) ?? false;
  if (stock === doc.stock && toolpaths === doc.toolpaths && !parked) return doc;
  return { ...doc, stock, toolpaths, ...(parked ? { boards: boards! } : {}) };
}

/** Every toolpath of the job, on whatever stock. */
export function allToolpaths(doc: BilldDocument): readonly Toolpath[] {
  return doc.boards ? [...doc.toolpaths, ...doc.boards.flatMap((b) => b.setup?.toolpaths ?? [])] : doc.toolpaths;
}

/** A list with some items changed; the same list when none were. */
export function mapSame<T>(list: readonly T[], f: (item: T) => T): readonly T[] {
  const out = list.map(f);
  return out.some((x, i) => x !== list[i]) ? out : list;
}
