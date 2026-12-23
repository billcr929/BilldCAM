// Where a dimension sits on the drawing: the points it measures between, and
// which dimension a set of picks means with the cursor where it is.

import { fits, type ConstraintKind } from './constraints';
import { add, cross, dist, distToSegment, dot, len, lerp, mul, sub, type Vec } from './geometry';
import { ORIGIN, X_AXIS, Y_AXIS, type Dimension, type DimensionKind, type Sketch } from './model';

/** What an extension line starts from: a point, or a stretch of line it can start anywhere on. Null for an axis. */
export type Witness = readonly [Vec, Vec] | null;

export type DimensionShape =
  | {
      readonly kind: 'linear';
      /** The middle of what is measured. The label's place is kept from here. */
      readonly anchor: Vec;
      /** Unit direction it measures along. */
      readonly dir: Vec;
      /** Where the two sides are along `dir`, mm from the anchor. */
      readonly from: number;
      readonly to: number;
      readonly sides: readonly [Witness, Witness];
    }
  | { readonly kind: 'radial'; readonly anchor: Vec; readonly r: number }
  | {
      readonly kind: 'angle';
      readonly anchor: Vec;
      /** Unit directions of the two sides, and how far each line runs along its own (mm from the corner). */
      readonly sides: readonly [AngleSide, AngleSide];
    };

export interface AngleSide {
  readonly dir: Vec;
  readonly near: number;
  readonly far: number;
}

const xy = (sketch: Sketch, id: string): Vec => (id === ORIGIN ? [0, 0] : [sketch.points[id]!.x, sketch.points[id]!.y]);

/** Ends of a line; an axis is a stretch of itself around the origin. */
function lineEnds(sketch: Sketch, id: string): [Vec, Vec] | null {
  if (id === X_AXIS) return [[0, 0], [1, 0]];
  if (id === Y_AXIS) return [[0, 0], [0, 1]];
  const c = sketch.curves[id];
  return c?.kind === 'line' ? [xy(sketch, c.a), xy(sketch, c.b)] : null;
}
const isAxis = (id: string) => id === X_AXIS || id === Y_AXIS;
const unit = (v: Vec): Vec => mul(v, 1 / (len(v) || 1));

export function dimensionShape(sketch: Sketch, d: Pick<Dimension, 'kind' | 'refs' | 'flip'>): DimensionShape {
  const [a, b] = d.refs as [string, string | undefined];
  if (d.kind === 'radius' || d.kind === 'diameter') {
    const c = sketch.curves[a]!;
    if (c.kind !== 'circle' && c.kind !== 'arc') throw new Error(`${a} is not round`);
    const anchor = xy(sketch, c.center);
    return { kind: 'radial', anchor, r: c.kind === 'circle' ? c.r : dist(anchor, xy(sketch, c.start)) };
  }
  const la = lineEnds(sketch, a);
  const lb = b === undefined ? null : lineEnds(sketch, b);
  if (d.kind === 'angle') {
    const lines = [la!, lb!] as const;
    const x = meeting(lines[0], lines[1]) ?? lines[0][0];
    const side = (l: readonly [Vec, Vec], i: 0 | 1): AngleSide => {
      const dir = unit(d.flip?.[i] ? sub(l[0], l[1]) : sub(l[1], l[0]));
      if (isAxis(d.refs[i]!)) return { dir, near: 0, far: Infinity };
      const s = l.map((p) => dot(sub(p, x), dir));
      return { dir, near: Math.min(...s), far: Math.max(...s) };
    };
    return { kind: 'angle', anchor: x, sides: [side(lines[0], 0), side(lines[1], 1)] };
  }

  const linear = (p: Vec, q: Vec, dir: Vec, sides: readonly [Witness, Witness], anchor = lerp(p, q, 0.5)): DimensionShape => ({
    kind: 'linear',
    anchor,
    dir,
    from: dot(sub(p, anchor), dir),
    to: dot(sub(q, anchor), dir),
    sides,
  });
  const line = lb ?? (b !== undefined ? la : null);
  if (d.kind === 'distance' && b !== undefined && line) {
    // From a line: measured square to it.
    const lineId = lb ? b : a;
    const otherId = lb ? a : b;
    const other = lineEnds(sketch, otherId);
    const p = other ? lerp(other[0], other[1], isAxis(otherId) ? 0 : 0.5) : xy(sketch, otherId);
    const u = unit(sub(line[1], line[0]));
    const foot = add(line[0], mul(u, dot(sub(p, line[0]), u)));
    const dir: Vec = dist(p, foot) > 1e-9 ? unit(sub(p, foot)) : [-u[1], u[0]];
    return linear(foot, p, dir, [isAxis(lineId) ? null : line, isAxis(otherId) ? null : (other ?? [p, p])]);
  }
  const [p, q] = b === undefined ? la! : [xy(sketch, a), xy(sketch, b)];
  const dir: Vec = d.kind === 'distanceX' ? [1, 0] : d.kind === 'distanceY' ? [0, 1] : unit(sub(q, p));
  return linear(p, q, dir, [[p, p], [q, q]]);
}

function meeting(a: readonly [Vec, Vec], b: readonly [Vec, Vec]): Vec | null {
  const [u, v] = [sub(a[1], a[0]), sub(b[1], b[0])];
  const den = cross(u, v);
  if (Math.abs(den) < 1e-9 * len(u) * len(v)) return null;
  return add(a[0], mul(u, cross(sub(b[0], a[0]), v) / den));
}

/** The place for a number dropped at `at`. */
export const labelAt = (sketch: Sketch, d: Pick<Dimension, 'kind' | 'refs' | 'flip'>, at: Vec): [number, number] => {
  const v = sub(at, dimensionShape(sketch, d).anchor);
  return [v[0], v[1]];
};

// ---- the dimension tool ----

export interface DimensionPick {
  readonly kind: DimensionKind;
  readonly refs: readonly string[];
  readonly flip?: readonly [boolean, boolean];
}

const DIMENSION_KINDS: readonly DimensionKind[] = ['distance', 'angle'];

/** Something round, picked together with something else, stands for its centre. */
function centred(sketch: Sketch, refs: readonly string[]): string[] {
  if (refs.length < 2) return [...refs];
  return refs.map((id) => {
    const c = sketch.curves[id];
    return c?.kind === 'circle' || c?.kind === 'arc' ? c.center : id;
  });
}

/** Can `id` be added to the picks? */
export function canPick(sketch: Sketch, refs: readonly string[], id: string): boolean {
  if (sketch.curves[id]?.kind === 'bezier' || refs.length > 1) return false;
  const all = centred(sketch, [...refs, id]);
  if (all.length === 1) return true;
  return fits(sketch, DIMENSION_KINDS as readonly ConstraintKind[], all) !== null;
}

/**
 * The dimension these picks make with the cursor at `at`, or null if they need
 * another pick. Two points out of line give a horizontal, vertical or straight
 * distance, whichever side of them the cursor is on; two lines give the angle
 * the cursor is in.
 */
export function dimensionFor(sketch: Sketch, picks: readonly string[], at: Vec): DimensionPick | null {
  const refs = centred(sketch, picks);
  const [a, b] = refs as [string, string | undefined];
  if (a === undefined) return null;
  const curve = sketch.curves[a];
  if (b === undefined) {
    if (curve?.kind === 'circle') return { kind: 'diameter', refs };
    if (curve?.kind === 'arc') return { kind: 'radius', refs };
    return curve?.kind === 'line' ? spread(refs, xy(sketch, curve.a), xy(sketch, curve.b), at) : null;
  }
  const [la, lb] = [lineEnds(sketch, a), lineEnds(sketch, b)];
  if (la && lb) {
    const [u, v] = [unit(sub(la[1], la[0])), unit(sub(lb[1], lb[0]))];
    const turn = cross(u, v);
    if (Math.abs(turn) < 1e-3) return { kind: 'distance', refs };
    const w = sub(at, meeting(la, lb)!);
    // The cursor as so much along one line and so much along the other says which of the four corners it is in.
    return { kind: 'angle', refs, flip: [cross(w, v) / turn < 0, cross(u, w) / turn < 0] };
  }
  // Kept point first, whichever was clicked first.
  if (la || lb) return { kind: 'distance', refs: la ? [b, a] : refs };
  return spread(refs, xy(sketch, a), xy(sketch, b), at);
}

function spread(refs: readonly string[], p: Vec, q: Vec, at: Vec): DimensionPick {
  const inside = (i: 0 | 1) => at[i] >= Math.min(p[i], q[i]) && at[i] <= Math.max(p[i], q[i]);
  const flat = Math.abs(p[0] - q[0]) < 1e-6 || Math.abs(p[1] - q[1]) < 1e-6;
  if (!flat && inside(0) && !inside(1)) return { kind: 'distanceX', refs };
  if (!flat && inside(1) && !inside(0)) return { kind: 'distanceY', refs };
  return { kind: 'distance', refs };
}

/** What a click at `p` lands on: a point first, then a curve, then the origin's axes (drawn `axis` mm long). */
export function refAt(
  sketch: Sketch,
  points: readonly { readonly p: Vec; readonly pointId?: string }[],
  curveId: string | null,
  p: Vec,
  tol: number,
  axis: number,
  ok: (id: string) => boolean,
): string | null {
  let best: string | null = null;
  let near = tol;
  for (const t of points) {
    const id = t.pointId;
    if (!id || !sketch.points[id] || !ok(id)) continue;
    const d = dist(t.p, p);
    if (d <= near) {
      best = id;
      near = d;
    }
  }
  if (best) return best;
  if (dist(p, [0, 0]) <= tol && ok(ORIGIN)) return ORIGIN;
  if (curveId && ok(curveId)) return curveId;
  if (distToSegment(p, [0, 0], [axis, 0]) <= tol && ok(X_AXIS)) return X_AXIS;
  if (distToSegment(p, [0, 0], [0, axis]) <= tol && ok(Y_AXIS)) return Y_AXIS;
  return null;
}
