// Stock setup worked out against the model: where the block is, how thick, and
// where the machine's zero sits. Heights here are model heights (mm above the
// sketch); G-code moves them to the machine's zero only when it is written.

import type { BilldDocument, Stock } from '../core/model';
import type { BuiltModel } from '../core/solid';
import type { Box } from '../core/geometry';
import { findLoops } from '../core/regions';
import { sketchBounds } from '../core/sketchQuery';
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
}

/**
 * Is a stock setup still waiting for a size or thickness? Boxes not filled in
 * yet are NaN; `setStock` refuses those, so they never reach a job.
 */
export function stockUnfinished(stock: Stock): boolean {
  const s = stock.size;
  return (s.kind === 'box' && ![s.minX, s.minY, s.maxX, s.maxY].every(Number.isFinite)) || (stock.thickness.kind === 'custom' && !Number.isFinite(stock.thickness.t));
}

/** Thinner than this (mm) counts as the same thickness. */
const TOL = 1e-6;

/** The stock's outline from above, or why it can't be found. */
export function stockRect(doc: BilldDocument, stock: Stock): { minX: number; minY: number; maxX: number; maxY: number } | string {
  const s = stock.size;
  if (s.kind === 'box' && ![s.minX, s.minY, s.maxX, s.maxY].every(Number.isFinite)) return 'Enter the stock size';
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

/** The box around the visible drawing and 3D models and the stock, or null when there is nothing. */
export function jobBounds(doc: BilldDocument): Box | null {
  const s = doc.stock ? stockRect(doc, doc.stock) : null;
  const all = [sketchBounds(doc), typeof s === 'string' ? null : s, ...(doc.reliefs ?? []).filter((r) => r.visible).map(reliefBox)].filter((b) => b !== null);
  if (all.length === 0) return null;
  return { minX: Math.min(...all.map((b) => b.minX)), minY: Math.min(...all.map((b) => b.minY)), maxX: Math.max(...all.map((b) => b.maxX)), maxY: Math.max(...all.map((b) => b.maxY)) };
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
    x = p.x;
    y = p.y;
  } else {
    x = xy.x;
    y = xy.y;
  }
  return { ...rect, bottom, top, zero: { x, y, z: stock.zZero === 'top' ? top : bottom }, safe: top + stock.safeZ };
}
