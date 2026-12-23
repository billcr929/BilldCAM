// Stock setup worked out against the model: where the block is, how thick, and
// where the machine's zero sits. Heights here are model heights (mm above the
// sketch); G-code moves them to the machine's zero only when it is written.

import { getBoundsPaths, type Paths64 } from 'clipper2-ts';
import type { BilldDocument, Stock, StockSize } from '../core/model';
import { SCALE, type BuiltModel } from '../core/solid';
import { MM_PER_INCH } from '../core/units';
import { findLoops } from '../core/regions';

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
}

/** Thinner than this (mm) counts as the same thickness. */
const TOL = 1e-6;

/** The stock's outline from above, or why it can't be found. */
export function stockRect(doc: BilldDocument, stock: Pick<Stock, 'size'>): { minX: number; minY: number; maxX: number; maxY: number } | string {
  const s = stock.size;
  if (s.kind === 'box') return { minX: s.minX, minY: s.minY, maxX: s.maxX, maxY: s.maxY };
  const loop = findLoops(doc, true).find((l) => l.key === s.key);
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

/**
 * The stock size a new setup starts from: what's built (or, before that,
 * every closed shape) plus 1/2" all round. One outline that covers it all is
 * followed when the sketch changes; otherwise it's a rectangle round everything.
 */
export function defaultStockSize(doc: BilldDocument, model: BuiltModel): StockSize {
  const margin = 0.5 * MM_PER_INCH;
  const loops = [...findLoops(doc, true)].sort((a, b) => b.area - a.area);
  const built = model.slabs.flatMap((s) => s.paths as Paths64);
  const all: Paths64 = built.length ? built : loops.map((l) => l.polygon.map(([x, y]) => ({ x: x * SCALE, y: y * SCALE })));
  if (all.length === 0) return { kind: 'box', minX: -3 * MM_PER_INCH, minY: -3 * MM_PER_INCH, maxX: 3 * MM_PER_INCH, maxY: 3 * MM_PER_INCH };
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
  const rect = stockRect(doc, stock);
  if (typeof rect === 'string') return rect;
  const h = modelHeight(model);
  let t: number;
  if (stock.thickness.kind === 'model') {
    if (h === null) return 'Nothing is built yet; type a thickness';
    t = h;
  } else {
    t = stock.thickness.t;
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
    x = p.x;
    y = p.y;
  } else {
    x = xy.x;
    y = xy.y;
  }
  return { ...rect, bottom, top, zero: { x, y, z: stock.zZero === 'top' ? top : bottom }, safe: top + stock.safeZ };
}
