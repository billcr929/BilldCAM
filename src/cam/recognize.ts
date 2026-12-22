// Smart CAM, part 1: read the 3D model and find what has to be cut.
//
// It reads the finished model, not the steps that built it, so a recess comes
// out the same whether it was cut down into a block (Way A) or left by
// extruding a ring around it (Way B). Steps are only used afterwards to name
// what was found ("Pocket1", "Extrude1 outline").
//
// What it finds, from the top down:
// - surface: stock above the model's top (model sitting at the bottom of a thicker board)
// - pocket:  an area inside the part whose top is lower than the part's top
// - hole:    an area cut all the way through, inside the part
// - outline: the outside edge of each part
//
// Carves are left out here; V-carving arrives in a later stage.

import type { Paths64 } from 'clipper2-ts';
import type { BilldDocument, BuildStep, OpKind, Side } from '../core/model';
import { buildModel, stepPaths, type BuiltModel } from '../core/solid';
import { findLoops } from '../core/regions';
import { formatLength } from '../core/units';
import type { StockBox } from './stock';
import { MIN_AREA, areaMm2, centre, meet, minus, offset, pieces, rectPaths, unite } from './clip';

/** `pins`: the holes for the dowels that line up a two-sided part. */
export type FeatureKind = 'surface' | 'pocket' | 'hole' | 'outline' | 'pins';

export interface CamFeature {
  /** Stable name, so an accepted toolpath stays tied to the same feature as the model changes. */
  readonly key: string;
  readonly name: string;
  readonly kind: FeatureKind;
  /** The area to cut (surface, pocket, hole), or the part inside the outline (outline). Clipper units. */
  readonly region: Paths64;
  /** Model heights the cut runs between, mm. */
  readonly top: number;
  readonly bottom: number;
  /** True when it goes all the way through the stock, so tabs make sense. */
  readonly through: boolean;
  /** The face it is cut from, in a two-sided job. Holes and outlines can be cut from either. */
  readonly side?: Side;
  /** Steps it was matched to, for names. */
  readonly stepIds: readonly string[];
}

/** The operations that make sense for each kind of feature; the first is what smart CAM proposes. */
export const OPS_FOR: Record<FeatureKind, readonly OpKind[]> = {
  surface: ['pocket'],
  pocket: ['pocket', 'profileInside'],
  hole: ['profileInside', 'pocket'],
  outline: ['profileOutside'],
  pins: ['pocket'],
};

const Z_TOL = 1e-6;

/** The model as CAM sees it: carves are not cut yet in this stage. */
export function camModel(doc: BilldDocument): BuiltModel {
  if (!doc.steps.some((s) => s.kind === 'carve' && s.enabled)) return buildModel(doc);
  return buildModel({ ...doc, steps: doc.steps.map((s) => (s.kind === 'carve' ? { ...s, enabled: false } : s)) });
}

/** Steps CAM doesn't cut yet, for the panel to list. */
export function uncutSteps(doc: BilldDocument): BuildStep[] {
  return doc.steps.filter((s) => s.kind === 'carve' && s.enabled);
}

const mmKey = (v: number) => Math.round(v * 100) / 100;
const placeKey = (p: Paths64) => {
  const [x, y] = centre(p);
  return `${mmKey(x)},${mmKey(y)}`;
};

/**
 * `side` is the face that is up. For the bottom, `model` and `stock` come
 * upside down (flipModel) but not mirrored, so areas still match the sketch.
 */
export function recognize(doc: BilldDocument, model: BuiltModel, stock: StockBox, side: Side = 'top'): CamFeature[] {
  const out: CamFeature[] = [];
  if (model.zMin === null || model.zMax === null || model.slabs.length === 0) return out;
  const zMin = model.zMin;
  const zMax = model.zMax;
  const loops = new Map(findLoops(doc, true).map((l) => [l.key, l]));
  const results = new Map(model.steps.map((r) => [r.id, r]));
  const areas = new Map<string, Paths64 | null>();
  const areaOf = (s: BuildStep) => {
    if (!areas.has(s.id)) areas.set(s.id, stepPaths(doc, s.profiles, loops));
    return areas.get(s.id)!;
  };
  /** Working steps whose `value` height is z and whose area meets `region` (grown a hair, so neighbours count). */
  const stepsAt = (z: number, value: 'top' | 'bottom', kinds: BuildStep['kind'][], region: Paths64, touch: boolean) =>
    doc.steps.filter((s) => {
      const r = results.get(s.id);
      if (!s.enabled || !r || r.error || !kinds.includes(s.kind)) return false;
      // A cut from the other face opens at this height rather than stopping there.
      if (s.kind !== 'extrude' && (s.side ?? 'top') !== side && s.go.kind !== 'through') return false;
      const h = value === 'top' ? r.top : r.bottom;
      if (h === null || Math.abs(h - z) > 1e-4) return false;
      const a = areaOf(s);
      return !!a && areaMm2(meet(a, touch ? offset(region, 0.01) : region)) > MIN_AREA;
    });
  const names = (steps: BuildStep[]) => steps.map((s) => s.name).join(', ');

  // Everything the part covers from above.
  let footprint: Paths64 = [];
  for (const s of model.slabs) footprint = unite(footprint, s.paths as Paths64);

  // Stock above the model's top.
  if (stock.top > zMax + 1e-3) {
    out.push({
      key: 'surface',
      name: 'Surface',
      kind: 'surface',
      region: rectPaths(stock.minX, stock.minY, stock.maxX, stock.maxY),
      top: stock.top,
      bottom: zMax,
      through: false,
      stepIds: [],
    });
  }

  // Pockets. At each height h (a slab boundary), the open area is the part's
  // footprint with nothing standing above h. Lower heights have smaller open
  // areas, each inside one at the height above. A piece is cut from where the
  // piece above it stopped down to the lowest height it keeps the same shape.
  const heights = [...new Set(model.slabs.slice(1).map((s) => s.z0))].sort((a, b) => b - a);
  interface Open {
    region: Paths64;
    top: number;
    bottom: number;
  }
  let above: Open[] = [];
  const done: Open[] = [];
  for (const h of heights) {
    let standing: Paths64 = [];
    for (const s of model.slabs) if (s.z0 >= h - Z_TOL) standing = unite(standing, s.paths as Paths64);
    const open = pieces(minus(footprint, standing)).filter((p) => areaMm2(p) > MIN_AREA);
    const next: Open[] = [];
    for (const p of open) {
      const parent = above.find((a) => areaMm2(meet(a.region, p)) > MIN_AREA);
      if (parent && areaMm2(minus(parent.region, p)) < MIN_AREA && areaMm2(minus(p, parent.region)) < MIN_AREA) {
        // Same shape as the piece above: that piece just goes deeper.
        parent.bottom = h;
        next.push(parent);
      } else {
        // Where the model top is the stock top, start there; extra stock above is cleared too.
        next.push({ region: p, top: parent ? parent.bottom : Math.max(zMax, stock.top), bottom: h });
      }
    }
    for (const a of above) if (!next.includes(a)) done.push(a);
    above = next;
  }
  done.push(...above);
  // A child starts where its parent stopped: the parent can't go deeper once it has split.
  done.sort((a, b) => b.top - a.top || b.bottom - a.bottom);
  // Pieces cut by the same steps to the same depth become one feature.
  const byKey = new Map<string, CamFeature>();
  for (const d of done) {
    const cuts = stepsAt(d.bottom, 'bottom', ['cut'], d.region, false);
    const around = cuts.length ? [] : stepsAt(d.bottom, 'bottom', ['extrude'], d.region, true);
    const steps = cuts.length ? cuts : around;
    const key = steps.length ? `pocket:${steps.map((s) => s.id).join('+')}:${mmKey(d.top)}` : `pocket@${mmKey(d.bottom)}:${placeKey(d.region)}`;
    const name = cuts.length ? names(cuts) : `Pocket to ${formatLength(d.bottom - zMin, doc.units)}`;
    const prev = byKey.get(key);
    if (prev) byKey.set(key, { ...prev, region: unite(prev.region, d.region) });
    else byKey.set(key, { key, name, kind: 'pocket', region: d.region, top: d.top, bottom: d.bottom, through: false, stepIds: steps.map((s) => s.id) });
  }
  out.push(...byKey.values());

  // Holes and outlines: the footprint's own holes are through-cuts, its outer edges are parts.
  const holes: CamFeature[] = [];
  const outlines: CamFeature[] = [];
  for (const piece of pieces(footprint)) {
    const [outer, ...inner] = piece;
    const part: Paths64 = [outer!];
    const ext = stepsAt(zMin, 'bottom', ['extrude'], part, false);
    outlines.push({
      key: ext.length ? `outline:${ext.map((s) => s.id).join('+')}` : `outline:${placeKey(part)}`,
      name: ext.length ? `${names(ext)} outline` : 'Outline',
      kind: 'outline',
      region: part,
      top: stock.top,
      bottom: stock.bottom,
      through: true,
      stepIds: ext.map((s) => s.id),
    });
    for (const h of inner) {
      // A part standing inside the hole is not part of the hole.
      const hole: Paths64 = minus([[...h].reverse()], footprint);
      const cut = stepsAt(zMin, 'bottom', ['cut'], hole, false);
      holes.push({
        key: cut.length ? `hole:${cut.map((s) => s.id).join('+')}:${placeKey(hole)}` : `hole:${placeKey(hole)}`,
        name: cut.length ? names(cut) : 'Hole',
        kind: 'hole',
        region: hole,
        top: stock.top,
        bottom: stock.bottom,
        through: true,
        stepIds: cut.map((s) => s.id),
      });
    }
  }
  // Several holes from one step share a name; number them so rows can be told apart.
  const count = new Map<string, number>();
  for (const h of holes) count.set(h.name, (count.get(h.name) ?? 0) + 1);
  const seen = new Map<string, number>();
  for (const h of holes) {
    if ((count.get(h.name) ?? 0) < 2) out.push(h);
    else {
      const n = (seen.get(h.name) ?? 0) + 1;
      seen.set(h.name, n);
      out.push({ ...h, name: `${h.name} (${n})` });
    }
  }
  out.push(...outlines);
  return out;
}
