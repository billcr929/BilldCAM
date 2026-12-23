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
  /** The shapes each inlay is made of: its toolpaths have none of their own. */
  readonly inlays?: (shapes: readonly string[]) => readonly string[];
}

function placeOf(doc: BilldDocument, stock: Stock | null, sheets: Sheets | undefined): Box | null {
  const s = stock?.size;
  if (!s) return null;
  if (s.kind === 'side') return { minX: s.x, minY: s.y, maxX: s.x + s.w + 2 * s.margin, maxY: s.y + s.l + 2 * s.margin };
  const loop = s.kind === 'shape' ? loopTable(doc).get(s.key) : undefined;
  // A plug's stock has no picked shapes of its own.
  if (s.kind === 'inlay' || (s.kind === 'shape' && !loop)) return null;
  const box = s.kind === 'box' ? s : pointsBox(loop!.polygon);
  const m = s.kind === 'shape' ? s.margin : 0;
  return { minX: box.minX - m, minY: box.minY - m, maxX: box.maxX + m + (sheets ? (sheets.count - 1) * sheets.pitch : 0), maxY: box.maxY + m };
}

/** The job with a change made to every setup in it; the same document when nothing changed. */
export function changeSetups(doc: BilldDocument, change: SetupChange): BilldDocument {
  const { stock: onStock = (s) => s, toolpaths: onToolpaths = (t) => t, inlays: onInlays } = change;
  const stock = doc.stock && onStock(doc.stock, doc.boards?.find((b) => b.setup === null)?.name ?? 'Stock');
  const toolpaths = onToolpaths(doc.toolpaths, doc.boards ? placeOf(doc, doc.stock, doc.sheets) : null);
  const boards = doc.boards?.map((b) => {
    if (!b.setup) return b;
    const s = onStock(b.setup.stock, b.name);
    const t = onToolpaths(b.setup.toolpaths, placeOf(doc, b.setup.stock, b.setup.sheets));
    return s === b.setup.stock && t === b.setup.toolpaths ? b : { ...b, setup: { ...b.setup, stock: s, toolpaths: t } };
  });
  const parked = boards?.some((b, i) => b !== doc.boards![i]) ?? false;
  const inlays = onInlays && doc.inlays?.map((n) => {
    const shapes = onInlays(n.shapes);
    return shapes === n.shapes ? n : { ...n, shapes };
  });
  const inlaid = inlays?.some((n, i) => n !== doc.inlays![i]) ?? false;
  if (stock === doc.stock && toolpaths === doc.toolpaths && !parked && !inlaid) return doc;
  return { ...doc, stock, toolpaths, ...(parked ? { boards: boards! } : {}), ...(inlaid ? { inlays: inlays! } : {}) };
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
