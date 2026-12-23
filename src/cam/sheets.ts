// Nested jobs: the model holds the parts of every sheet, but only one sheet is
// on the machine at a time. This picks out what stands on the active one.

import { FillRule, union, type Paths64 } from 'clipper2-ts';
import type { BilldDocument, Sheets, Toolpath } from '../core/model';
import { findLoops } from '../core/regions';
import type { BuiltModel } from '../core/solid';
import type { CamPlan } from './plan';
import type { CamFeature } from './recognize';
import { SCALE, centre, meet, offset, pieces, unite } from './clip';
import type { StockBox } from './stock';

/** The active sheet's part of an area: the pieces whose middle is nearer it than the next sheet. */
export function piecesOn(sheets: Sheets, stock: StockBox, area: Paths64): Paths64[] {
  const spare = (sheets.pitch - (stock.maxX - stock.minX)) / 2;
  const first = sheets.active === 0;
  const last = sheets.active === sheets.count - 1;
  return pieces(area).filter((p) => {
    const [x] = centre(p);
    return (first || x >= stock.minX - spare) && (last || x < stock.maxX + spare);
  });
}

/** The model with only the active sheet's parts. Heights stay those of the whole job. */
export function modelOnSheet(doc: BilldDocument, model: BuiltModel, stock: StockBox): BuiltModel {
  if (!doc.sheets || doc.sheets.count < 2) return model;
  let footprint: Paths64 = [];
  for (const s of model.slabs) footprint = unite(footprint, s.paths as Paths64);
  // A hair wider, so rounding can't shave the parts.
  const here = offset(piecesOn(doc.sheets, stock, footprint).flat(), 0.01);
  return { ...model, slabs: model.slabs.map((s) => ({ ...s, paths: meet(s.paths as Paths64, here) })) };
}

/**
 * Before nesting: holes known by their place get the key they'll have once
 * nested, when one toolpath cuts the same hole in every part.
 */
export function rekeyHoles(plan: CamPlan, toolpaths: readonly Toolpath[]): Record<string, string> {
  const byKey = new Map<string, CamFeature>(plan.features.map((f) => [f.key, f]));
  const out: Record<string, string> = {};
  for (const t of toolpaths) {
    const f = t.shapes ? undefined : byKey.get(t.key);
    if (f?.kind === 'hole' && f.groupKey) out[t.id] = f.groupKey;
  }
  return out;
}

/** The area of picked shapes: shapes inside other picked shapes become islands. Null if one is gone. */
export function shapesRegion(doc: BilldDocument, keys: readonly string[]): Paths64 | null {
  const loops = findLoops(doc, true);
  const picked = keys.map((k) => loops.find((l) => l.key === k));
  if (picked.some((l) => !l)) return null;
  return union(
    picked.map((l) => l!.polygon.map(([x, y]) => ({ x: Math.round(x * SCALE), y: Math.round(y * SCALE) }))),
    FillRule.EvenOdd,
  );
}
