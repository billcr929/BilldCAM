// What there is to cut on each face of a two-sided job.

import type { BilldDocument, Side } from '../core/model';
import { flipModel, type BuiltModel } from '../core/solid';
import { recognize, type CamFeature } from './recognize';
import type { StockBox } from './stock';
import { discs, otherSide, pinCentres, turnPaths, type Turn } from './turn';

/** What there is to cut on each face, each in the coordinates the board has with that face up. */
export function twoSidedFeatures(doc: BilldDocument, model: BuiltModel, full: StockBox, turn: Turn) {
  const two = doc.stock!.twoSided!;
  const first = two.first;
  const second = otherSide(first);
  const above = recognize(doc, model, full);
  const under = recognize(doc, flipModel(model, turn.zSum), full, 'bottom');
  const goesThrough = (f: CamFeature) => f.kind === 'hole' || f.kind === 'outline';
  const pins = pinCentres(doc.stock!, full);
  const own: CamFeature[] = [
    ...above.filter((f) => !goesThrough(f)).map((f) => ({ ...f, side: 'top' as const })),
    ...under.filter((f) => !goesThrough(f)).map((f) => ({ ...f, side: 'bottom' as const, key: `under/${f.key}`, region: turnPaths(f.region, turn) })),
  ];
  if (pins.length) {
    own.unshift({
      key: 'pins',
      name: 'Pin holes',
      kind: 'pins',
      region: discs(pins, two.pins!.diameter / 2),
      top: full.top,
      bottom: full.bottom - two.pins!.into,
      through: false,
      side: first,
      stepIds: [],
    });
  }
  // Holes and outlines wait for the second face, so the part stays in the board until the end.
  const through = above.filter(goesThrough).map((f) => ({ ...f, side: second }));
  /** A feature as it is with `side` up; holes and outlines can be cut from either face. */
  const on = (f: CamFeature, side: Side, box: StockBox): CamFeature =>
    goesThrough(f) ? { ...f, side, region: side === 'bottom' ? turnPaths(f.region, turn) : f.region, top: box.top, bottom: box.bottom } : f;
  return { own, through, on };
}
