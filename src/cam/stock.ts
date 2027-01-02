// Stock setup worked out against the model: where the block is, how thick, and
// where the machine's zero sits. Heights here are model heights (mm above the
// sketch); G-code moves them to the machine's zero only when it is written.

import { getBoundsPaths, type Paths64 } from 'clipper2-ts';
import { setupOf } from '../core/boardCommands';
import { plugRect } from './plugStock';
import type { BilldDocument, Board, Stock, StockSize } from '../core/model';
import { SCALE, type BuiltModel } from '../core/solid';
import { MM_PER_INCH } from '../core/units';
import { findLoops } from '../core/regions';
import type { Box } from '../core/geometry';
import { loopTable } from '../core/areas';
import { sketchBounds } from '../core/sketchQuery';
import { MIN_AREA, areaMm2, meet } from './clip';
import { discs, pinCentres } from './turn';
import { reliefBox } from './relief/place';

export interface StockBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  /** Model heights of the stock's bottom and top. */
  readonly bottom: number;
  readonly top: number;
  /** The machine's X0 Y0 Z0, in model coordinates. */
  readonly zero: { readonly x: number; readonly y: number; readonly z: number };
  /** Model height rapid moves travel at. */
  readonly safe: number;
  /** Wood may stand this high, above `top` (a board whose other face may not have been surfaced): rapids stop above it. */
  readonly woodTop?: number;
}

/**
 * Is a stock setup still waiting for a size or thickness? Boxes not filled in
 * yet are NaN; `setStock` refuses those, so they never reach a job.
 */
export function stockUnfinished(stock: Stock): boolean {
  const s = stock.size;
  return (s.kind === 'box' && ![s.minX, s.minY, s.maxX, s.maxY].every(Number.isFinite)) || (stock.thickness.kind === 'custom' && !Number.isFinite(stock.thickness.t)) || (stock.tiling !== undefined && !Number.isFinite(stock.tiling.reach));
}

const NO_SIDE = 'The side it was made from is gone; pick it again';
/** Thinner than this (mm) counts as the same thickness. */
const TOL = 1e-6;

/** The stock's outline from above, or why it can't be found. */
export function stockRect(doc: BilldDocument, stock: Pick<Stock, 'size'>): { minX: number; minY: number; maxX: number; maxY: number } | string {
  const s = stock.size;
  if (s.kind === 'box' && ![s.minX, s.minY, s.maxX, s.maxY].every(Number.isFinite)) return 'Enter the stock size';
  if (s.kind === 'box') return { minX: s.minX, minY: s.minY, maxX: s.maxX, maxY: s.maxY };
  if (s.kind === 'inlay') return plugRect(doc, stock);
  if (s.kind === 'side') return s.w > 0 ? { minX: s.x, minY: s.y, maxX: s.x + s.w + 2 * s.margin, maxY: s.y + s.l + 2 * s.margin } : NO_SIDE;
  const loop = loopTable(doc).get(s.key);
  if (!loop) return 'The shape the stock was sized from is gone';
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of loop.polygon) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { minX: minX - s.margin, minY: minY - s.margin, maxX: maxX + s.margin, maxY: maxY + s.margin };
}

/** Room left between boards, mm. */
export const BOARD_GAP = 50.8;

/** Where a board lies, with all the sheets nested on it, or why that can't be found. */
export function boardSpan(doc: BilldDocument, board: Board): Box | string {
  const { stock, sheets } = setupOf(doc, board);
  const r = stockRect(doc, stock);
  return typeof r === 'string' || !sheets ? r : { ...r, maxX: r.maxX + (sheets.count - 1) * sheets.pitch };
}

/** The box around the visible drawing, 3D models and every board, or null when there is nothing. */
export function jobBounds(doc: BilldDocument): Box | null {
  const boards = doc.boards ? doc.boards.map((b) => boardSpan(doc, b)) : doc.stock ? [stockRect(doc, doc.stock)] : [];
  const models = (doc.reliefs ?? []).filter((r) => r.visible).map(reliefBox);
  return [sketchBounds(doc), ...models, ...boards].reduce<Box | null>((b, s) => {
    if (!s || typeof s === 'string') return b;
    if (!b) return s;
    return { minX: Math.min(b.minX, s.minX), minY: Math.min(b.minY, s.minY), maxX: Math.max(b.maxX, s.maxX), maxY: Math.max(b.maxY, s.maxY) };
  }, null);
}

/**
 * The stock size a new setup starts from: what's built (or, before that,
 * every closed shape) plus 1/2" all round. One outline that covers it all is
 * followed when the sketch changes; otherwise it's a rectangle round everything.
 * Null when there is nothing to go by.
 */
export function defaultStockSize(doc: BilldDocument, model: BuiltModel): StockSize | null {
  const margin = 0.5 * MM_PER_INCH;
  const loops = [...findLoops(doc, true)].sort((a, b) => b.area - a.area);
  const built = model.slabs.flatMap((s) => s.paths as Paths64);
  const all: Paths64 = built.length ? built : loops.map((l) => l.polygon.map(([x, y]) => ({ x: x * SCALE, y: y * SCALE })));
  if (all.length === 0) return null;
  const b = getBoundsPaths(all);
  const box = { minX: b.left / SCALE, minY: b.top / SCALE, maxX: b.right / SCALE, maxY: b.bottom / SCALE };
  const near = (p: number, q: number) => Math.abs(p - q) < 0.01;
  for (const l of loops) {
    const r = stockRect(doc, { size: { kind: 'shape', key: l.key, margin: 0 } });
    if (typeof r !== 'string' && near(r.minX, box.minX) && near(r.minY, box.minY) && near(r.maxX, box.maxX) && near(r.maxY, box.maxY)) return { kind: 'shape', key: l.key, margin };
  }
  return { kind: 'box', minX: box.minX - margin, minY: box.minY - margin, maxX: box.maxX + margin, maxY: box.maxY + margin };
}

/** The model's height, or null when nothing is built. */
export function modelHeight(model: BuiltModel): number | null {
  return model.zMin === null || model.zMax === null ? null : model.zMax - model.zMin;
}

export function resolveStock(doc: BilldDocument, model: BuiltModel): StockBox | string {
  const stock = doc.stock;
  if (!stock) return 'Set up stock first';
  const first = stockRect(doc, stock);
  if (typeof first === 'string') return first;
  // On a nested job the stock, and the zero on it, stand at the active sheet.
  const dx = doc.sheets ? doc.sheets.active * doc.sheets.pitch : 0;
  if (doc.sheets && doc.sheets.count > 1 && first.maxX - first.minX > doc.sheets.pitch + TOL) return 'The sheets overlap. Nest the parts again.';
  if (doc.sheets && doc.sheets.count > 1 && stock.twoSided) return 'Two-sided stock can’t have more than one sheet';
  if (stock.tiling && !Number.isFinite(stock.tiling.reach)) return 'Enter the machine travel';
  if (stock.tiling && stock.twoSided) return 'Two-sided stock can’t be cut in tiles';
  const rect = { ...first, minX: first.minX + dx, maxX: first.maxX + dx };
  // Two boards on the same spot would each take the other's parts.
  const open = doc.boards?.find((b) => b.setup === null);
  const mine = open && boardSpan(doc, open);
  if (mine && typeof mine !== 'string')
    for (const b of doc.boards!) {
      const o = b === open ? 'itself' : boardSpan(doc, b);
      if (typeof o !== 'string' && Math.min(o.maxX, mine.maxX) - Math.max(o.minX, mine.minX) > TOL && Math.min(o.maxY, mine.maxY) - Math.max(o.minY, mine.minY) > TOL) return `It overlaps ${b.name}`;
    }
  const h = modelHeight(model);
  let t: number;
  if (stock.thickness.kind === 'model') {
    if (h === null) return 'Nothing is built yet; type a thickness';
    t = h;
  } else {
    t = stock.thickness.t;
    if (!Number.isFinite(t)) return 'Enter the stock thickness';
    if (h !== null && t < h - TOL) return 'The stock is thinner than the model';
  }
  let bottom: number;
  if (model.zMin === null || model.zMax === null) bottom = 0;
  else bottom = stock.modelAt === 'top' ? model.zMax - t : model.zMin;
  const top = bottom + t;

  let x: number;
  let y: number;
  const xy = stock.xyZero;
  if (xy.kind === 'anchor') {
    x = rect.minX + xy.fx * (rect.maxX - rect.minX);
    y = rect.minY + xy.fy * (rect.maxY - rect.minY);
  } else if (xy.kind === 'point') {
    const p = doc.sketch.points[xy.pointId];
    if (!p) return 'The X/Y zero point is gone; pick it again';
    x = p.x + dx;
    y = p.y;
  } else {
    x = xy.x + dx;
    y = xy.y;
  }
  if (stock.twoSided?.pins) {
    const { diameter } = stock.twoSided.pins;
    const at = pinCentres(stock, rect);
    const edge = diameter / 2;
    if (at.some((p) => p.x - edge < rect.minX || p.x + edge > rect.maxX || p.y - edge < rect.minY || p.y + edge > rect.maxY)) return 'A pin is off the stock';
    if (Math.hypot(at[1]!.x - at[0]!.x, at[1]!.y - at[0]!.y) < diameter + 1) return 'The pins are too close together';
    const holes = discs(at, edge);
    if (model.slabs.some((s) => areaMm2(meet(s.paths as Paths64, holes)) > MIN_AREA)) return 'A pin is inside the part';
  }
  return { ...rect, bottom, top, zero: { x, y, z: stock.zZero === 'top' ? top : bottom }, safe: top + stock.safeZ };
}
