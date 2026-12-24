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

import { getBoundsPaths, type Paths64, type Rect64 } from 'clipper2-ts';
import type { BilldDocument, BuildStep, OpKind, Side } from '../core/model';
import { SCALE, buildModel, stepPaths, type BuiltModel } from '../core/solid';
import { isRepeated, keysWithCopies } from '../core/patterns';
import { loopTable } from '../core/areas';
import { formatLength } from '../core/units';
import type { StockBox } from './stock';
import { edgeCurves, holeKey, holeShape, isPlace } from '../core/keys';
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
  /** Holes: the key of the feature they are part of once the job is nested. */
  readonly groupKey?: string;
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
  if (!doc.steps.some((s) => s.kind === 'carve' && s.enabled)) return buildModel(doc, true);
  return buildModel({ ...doc, steps: doc.steps.map((s) => (s.kind === 'carve' ? { ...s, enabled: false } : s)) }, true);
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

const holesOf = (ids: readonly string[]) => `hole:${ids.join('+')}:`;

/**
 * `side` is the face that is up. For the bottom, `model` and `stock` come
 * upside down (flipModel) but not mirrored, so areas still match the sketch.
 */
export function recognize(doc: BilldDocument, model: BuiltModel, stock: StockBox, side: Side = 'top'): CamFeature[] {
  const out: CamFeature[] = [];
  if (model.zMin === null || model.zMax === null || model.slabs.length === 0) return out;
  const zMin = model.zMin;
  const zMax = model.zMax;
  const loops = loopTable(doc);
  const results = new Map(model.steps.map((r) => [r.id, r]));
  const areas = new Map<string, Paths64 | null>();
  const areaOf = (s: BuildStep) => {
    if (!areas.has(s.id)) areas.set(s.id, stepPaths(doc, s.profiles, loops));
    return areas.get(s.id)!;
  };
  const boxes = new Map<string, Rect64[]>();
  const boxesOf = (s: BuildStep) => {
    if (!boxes.has(s.id)) boxes.set(s.id, areaOf(s)!.map((p) => getBoundsPaths([p])));
    return boxes.get(s.id)!;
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
      if (!a) return false;
      // Only outlines whose box reaches the region can matter: a pattern or a nested job may have hundreds that don't.
      const r2 = touch ? offset(region, 0.01) : region;
      const box = getBoundsPaths(r2);
      const close = a.filter((_, i) => {
        const b = boxesOf(s)[i]!;
        return b.left <= box.right && b.right >= box.left && b.top <= box.bottom && b.bottom >= box.top;
      });
      return close.length > 0 && areaMm2(meet(close, r2)) > MIN_AREA;
    });
  /** Steps a pattern repeats: their holes are one feature, so it stays the same one when the pattern changes. */
  const repeated = new Set(doc.patterns.length ? doc.steps.filter((s) => isRepeated(doc, s.profiles)).map((s) => s.id) : []);
  /** Holes an extrude was drawn around, where a pattern repeats them: the group each belongs to. */
  const families: { key: string; box: Rect64; area: number }[] = [];
  if (doc.patterns.length) {
    const left = new Set<string>();
    for (const s of doc.steps) {
      if (s.kind !== 'extrude' || !s.enabled) continue;
      for (const p of s.profiles) if (p.kind === 'area') for (const h of p.holes) left.add(h);
    }
    for (const h of left) {
      const all = keysWithCopies(doc, [h]);
      if (all.length < 2) continue;
      for (const k of all) {
        const path = loops.get(k)?.polygon.map(([x, y]) => ({ x: Math.round(x * SCALE), y: Math.round(y * SCALE) }));
        if (path) families.push({ key: `hole:around:${h}:*`, box: getBoundsPaths([path]), area: areaMm2([path]) });
      }
    }
  }
  const familyOf = (path: Paths64[number]) => {
    if (!families.length) return null;
    const b = getBoundsPaths([path]);
    const a = areaMm2([path]);
    const near = (p: number, q: number) => Math.abs(p - q) <= 10;
    const same = (o: Rect64) => near(o.left, b.left) && near(o.right, b.right) && near(o.top, b.top) && near(o.bottom, b.bottom);
    return families.find((f) => same(f.box) && Math.abs(f.area - a) < 0.01 * a)?.key ?? null;
  };
  /** The one shape among `keys` with this outline, if there is just one. */
  const shapeOf = (path: Paths64[number], keys: Iterable<string>): string | null => {
    const b = getBoundsPaths([path]);
    const a = areaMm2([path]);
    const near = (p: number, q: number) => Math.abs(p - q) <= 10;
    const fits = [...new Set(keys)].filter((k) => {
      const shape = loops.get(k)?.polygon.map(([x, y]) => ({ x: Math.round(x * SCALE), y: Math.round(y * SCALE) }));
      if (!shape) return false;
      const o = getBoundsPaths([shape]);
      return near(o.left, b.left) && near(o.right, b.right) && near(o.top, b.top) && near(o.bottom, b.bottom) && Math.abs(areaMm2([shape]) - a) < 0.01 * a;
    });
    return fits.length === 1 ? fits[0]! : null;
  };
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
    if (prev) byKey.set(key, { ...prev, region: [...prev.region, ...d.region] });
    else byKey.set(key, { key, name, kind: 'pocket', region: d.region, top: d.top, bottom: d.bottom, through: false, stepIds: steps.map((s) => s.id) });
  }
  for (const f of byKey.values()) out.push({ ...f, region: unite(f.region) });

  // Holes and outlines: the footprint's own holes are through-cuts, its outer edges are parts.
  const holes: CamFeature[] = [];
  const outlines: CamFeature[] = [];
  for (const piece of pieces(footprint)) {
    const [outer, ...inner] = piece;
    const part: Paths64 = [outer!];
    const ext = stepsAt(zMin, 'bottom', ['extrude'], part, false);
    const key = ext.length ? `outline:${ext.map((s) => s.id).join('+')}` : `outline:${placeKey(part)}`;
    // Parts extruded by the same step are cut out by one toolpath.
    const twin = outlines.findIndex((o) => o.key === key);
    // One standing inside another's outline can't share its toolpath.
    const apart = twin >= 0 && areaMm2(meet(outlines[twin]!.region, part)) < MIN_AREA;
    if (apart) outlines[twin] = { ...outlines[twin]!, region: [...outlines[twin]!.region, outer!] };
    else outlines.push({
      key: twin >= 0 ? `${key}:${placeKey(part)}` : key,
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
      // On a nested job one toolpath cuts the same step's holes in every part, wherever they ended up.
      const groupKey = cut.length ? `${holesOf(cut.map((s) => s.id))}*` : ext.length ? `hole:around:${ext.map((s) => s.id).join('+')}:*` : undefined;
      const group = doc.sheets && groupKey ? groupKey : cut.length && cut.every((s) => repeated.has(s.id)) ? groupKey! : cut.length ? null : familyOf(h);
      // Known by the shape that made it, so it stays itself when it is moved, turned or flipped.
      const shape = group ? null : shapeOf(h, cut.length ? cut.flatMap((s) => s.profiles.map((p) => p.key)) : ext.flatMap((s) => s.profiles.flatMap((p) => (p.kind === 'area' ? p.holes : []))));
      const same = group ? holes.findIndex((x) => x.key === group) : -1;
      if (same >= 0) {
        holes[same] = { ...holes[same]!, region: [...holes[same]!.region, ...hole] };
        continue;
      }
      holes.push({
        ...(groupKey ? { groupKey } : {}),
        key: group ? group : shape ? holeKey(cut.map((s) => s.id), shape) : cut.length ? `${holesOf(cut.map((s) => s.id))}${placeKey(hole)}` : `hole:${placeKey(hole)}`,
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
  // A part stood on its side has its outline already, unless there is stock left around it.
  const cutOut = doc.stock?.size.kind === 'side' && areaMm2(minus(rectPaths(stock.minX, stock.minY, stock.maxX, stock.maxY), offset(unite(pieces(footprint).map((p) => p[0]!)), 0.01))) < MIN_AREA;
  if (!cutOut) out.push(...outlines);
  return out;
}

/** The steps in a hole's key. */
const holeKeyOwner = (key: string) => key.split(':')[1];

/**
 * The feature a toolpath cuts. One accepted for a single hole goes on to cut
 * the whole pattern once that hole is repeated.
 */
export function featureFor(features: ReadonlyMap<string, CamFeature>, key: string): CamFeature | undefined {
  const same = features.get(key);
  if (same || !key.startsWith('hole:')) return same;
  const group = features.get(key.replace(/[^:]*$/, '*'));
  if (group) return group;
  const all = [...features.values()].filter((f) => f.kind === 'hole');
  const tail = key.slice(key.lastIndexOf(':') + 1);
  if (isPlace(tail)) {
    // A file from before holes were known by their shape. One no cut made had its place alone.
    const cuts = key.slice(0, key.length - tail.length);
    return all.find((f) => f.key.startsWith(cuts === 'hole:' ? 'hole:around:' : cuts) && f.region.some((p) => placeKey([p]) === tail));
  }
  // An edit can change what the shape is made of. What is left of it is still that hole, if only one hole has any.
  const shape = holeShape(key);
  if (!shape) return undefined;
  const edge = new Set(edgeCurves(shape));
  const left = all.filter((f) => {
    const now = holeShape(f.key);
    return now && holeKeyOwner(f.key) === holeKeyOwner(key) && edgeCurves(now).some((c) => edge.has(c));
  });
  return left.length === 1 ? left[0] : undefined;
}
