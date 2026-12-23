// Dimensions and constraints: what each kind can be put on, how to measure it,
// and the equations it stands for. No solving here (see solver.ts) and no
// changes to the document (see constraintCommands.ts).

import type { SketchPrimitive } from '@salusoft89/planegcs';
import { cross, dist, dot, len, mul, sub, type Vec } from './geometry';
import {
  curveEnds,
  curvePointIds,
  ORIGIN,
  X_AXIS,
  Y_AXIS,
  type Constraint,
  type Dimension,
  type DimensionKind,
  type GeometricKind,
  type Sketch,
} from './model';

export type ConstraintKind = GeometricKind | DimensionKind;

const DIMENSIONS: ReadonlySet<string> = new Set<DimensionKind>(['distance', 'distanceX', 'distanceY', 'radius', 'diameter', 'angle']);

export const isDimension = (c: Constraint): c is Dimension => DIMENSIONS.has(c.kind);

/** A constraint that shapes the sketch: anything but a reference dimension. */
export const isDriving = (c: Constraint): boolean => !isDimension(c) || c.value !== null;

/** Where things are right now. The solver changes this; the sketch says what is joined to what. */
export interface Placement {
  readonly points: Readonly<Record<string, Vec>>;
  /** Circle radii by curve id. */
  readonly radii: Readonly<Record<string, number>>;
}

export function placementOf(sketch: Sketch): Placement {
  const points: Record<string, Vec> = {};
  const radii: Record<string, number> = {};
  for (const p of Object.values(sketch.points)) points[p.id] = [p.x, p.y];
  for (const c of Object.values(sketch.curves)) if (c.kind === 'circle') radii[c.id] = c.r;
  return { points, radii };
}

// ---- what a constraint can refer to ----

type RefType = 'P' | 'L' | 'R' | 'B';

/** P: point, L: line or axis, R: circle or arc, B: Bézier curve. */
function refType(sketch: Sketch, id: string): RefType | null {
  if (id === ORIGIN) return 'P';
  if (id === X_AXIS || id === Y_AXIS) return 'L';
  if (Object.hasOwn(sketch.points, id)) return 'P';
  const c = Object.hasOwn(sketch.curves, id) ? sketch.curves[id] : undefined;
  if (!c) return null;
  return c.kind === 'line' ? 'L' : c.kind === 'bezier' ? 'B' : 'R';
}

const isBuiltIn = (id: string): boolean => id === ORIGIN || id === X_AXIS || id === Y_AXIS;

/** The picks each kind takes. Picks can come in any order; they are stored in this one. */
const TAKES: Record<ConstraintKind, readonly string[]> = {
  coincident: ['PP'],
  pointOn: ['PL', 'PR'],
  midpoint: ['PL'],
  horizontal: ['L', 'PP'],
  vertical: ['L', 'PP'],
  parallel: ['LL'],
  perpendicular: ['LL'],
  collinear: ['LL'],
  equal: ['LL', 'RR'],
  tangent: ['LR', 'RR', 'LB', 'RB', 'BB'],
  concentric: ['RR'],
  symmetric: ['PPL'],
  fix: ['P', 'L', 'R', 'B'],
  distance: ['L', 'PP', 'PL', 'LL'],
  distanceX: ['L', 'PP'],
  distanceY: ['L', 'PP'],
  radius: ['R'],
  diameter: ['R'],
  angle: ['LL'],
};

const ORDER = 'PLRB';

/** The picks in stored order, or null when this kind can't go on them. */
export function orderRefs(sketch: Sketch, kind: ConstraintKind, refs: readonly string[]): string[] | null {
  if (new Set(refs).size !== refs.length || refs.every(isBuiltIn)) return null;
  const typed = refs.map((id) => ({ id, t: refType(sketch, id) }));
  if (typed.some((r) => !r.t)) return null;
  typed.sort((a, b) => ORDER.indexOf(a.t!) - ORDER.indexOf(b.t!));
  if (!TAKES[kind]?.includes(typed.map((r) => r.t).join(''))) return null;
  const out = typed.map((r) => r.id);
  // A line or point can't be held to an axis or the origin's own length, midpoint or radius.
  if ((kind === 'midpoint' || kind === 'equal') && out.some((id) => id === X_AXIS || id === Y_AXIS)) return null;
  if (kind === 'tangent' && typed.some((r) => r.t === 'B') && !joint(sketch, out[0]!, out[1]!, [])) return null;
  return out;
}

/**
 * Picks made so far, for a button that can mean any of `kinds`: the constraint
 * they make, 'more' when another pick could complete one, or null.
 */
export function fits<K extends ConstraintKind>(sketch: Sketch, kinds: readonly K[], refs: readonly string[]): { kind: K; refs: string[] } | 'more' | null {
  for (const kind of kinds) {
    const done = orderRefs(sketch, kind, refs);
    if (done) return { kind, refs: done };
  }
  if (new Set(refs).size !== refs.length) return null;
  const types = refs.map((id) => refType(sketch, id));
  if (types.some((t) => !t)) return null;
  const partOf = (take: string) => {
    let rest = take;
    for (const t of types) {
      if (!rest.includes(t!)) return false;
      rest = rest.replace(t!, '');
    }
    return rest.length > 0;
  };
  return kinds.some((k) => TAKES[k].some(partOf)) ? 'more' : null;
}

/** Sketch points a reference stands on. The origin and axes have none: they never move. */
export function refPoints(sketch: Sketch, id: string): string[] {
  if (isBuiltIn(id)) return [];
  const c = sketch.curves[id];
  return c ? curvePointIds(c) : [id];
}

/**
 * The point where two curves touch end to end: a shared end, or an end of one
 * that is held on the other. Null when they only touch along the way.
 */
function joint(sketch: Sketch, a: string, b: string, others: readonly Constraint[]): string | null {
  const ends = (id: string): readonly string[] => {
    const c = sketch.curves[id];
    return (c && curveEnds(c)) ?? [];
  };
  const [ea, eb] = [ends(a), ends(b)];
  const shared = ea.find((p) => eb.includes(p));
  if (shared) return shared;
  for (const c of others) {
    if (c.kind !== 'pointOn') continue;
    const [p, on] = c.refs as [string, string];
    if ((on === b && ea.includes(p)) || (on === a && eb.includes(p))) return p;
  }
  return null;
}

// ---- measuring ----

class Reader {
  constructor(
    private sketch: Sketch,
    private at: Placement,
  ) {}
  p(id: string): Vec {
    return id === ORIGIN ? [0, 0] : this.at.points[id]!;
  }
  line(id: string): [Vec, Vec] {
    if (id === X_AXIS) return [[0, 0], [1, 0]];
    if (id === Y_AXIS) return [[0, 0], [0, 1]];
    const c = this.sketch.curves[id]!;
    if (c.kind !== 'line') throw new Error(`${id} is not a line`);
    return [this.p(c.a), this.p(c.b)];
  }
  /** Unit direction, or zero for a line with no length. */
  dir(id: string, flip = false): Vec {
    const [a, b] = this.line(id);
    return unit(flip ? sub(a, b) : sub(b, a));
  }
  r(id: string): number {
    const c = this.sketch.curves[id]!;
    return c.kind === 'arc' ? dist(this.p(c.center), this.p(c.start)) : this.at.radii[id]!;
  }
  /** Distance from a line, positive on its left. */
  side(p: Vec, line: string): number {
    return cross(this.dir(line), sub(p, this.line(line)[0]));
  }
}

const unit = (v: Vec): Vec => {
  const l = len(v);
  return l > 0 ? mul(v, 1 / l) : [0, 0];
};

/** Angle from in line with each other, radians: 0 when u and v run along the same line, either way. */
const skew = (u: Vec, v: Vec): number => {
  const [s, c] = [cross(u, v), dot(u, v)];
  return c < 0 ? Math.atan2(-s, -c) : Math.atan2(s, c);
};
/** Angle from square to each other. */
const offSquare = (u: Vec, v: Vec): number => skew([-u[1], u[0]], v);

const centerOf = (sketch: Sketch, id: string): string => {
  const c = sketch.curves[id]!;
  if (c.kind !== 'circle' && c.kind !== 'arc') throw new Error(`${id} has no centre`);
  return c.center;
};

const DEG = 180 / Math.PI;

/** The size a dimension reads now: mm, or degrees between 0 and 180. */
export function measure(sketch: Sketch, d: Pick<Dimension, 'kind' | 'refs' | 'flip'>, at: Placement = placementOf(sketch)): number {
  const g = new Reader(sketch, at);
  const [a, b] = d.refs as [string, string | undefined];
  const lineLike = refType(sketch, a) === 'L';
  switch (d.kind) {
    case 'radius':
      return g.r(a);
    case 'diameter':
      return 2 * g.r(a);
    case 'angle': {
      const [u, v] = [g.dir(a, d.flip?.[0]), g.dir(b!, d.flip?.[1])];
      return Math.atan2(Math.abs(cross(u, v)), dot(u, v)) * DEG;
    }
    case 'distance':
      if (b === undefined) return dist(...g.line(a));
      if (lineLike) return Math.abs(g.side(g.line(b)[0], a));
      return refType(sketch, b) === 'L' ? Math.abs(g.side(g.p(a), b)) : dist(g.p(a), g.p(b));
    case 'distanceX':
    case 'distanceY': {
      const [p, q] = b === undefined ? g.line(a) : [g.p(a), g.p(b)];
      const i = d.kind === 'distanceX' ? 0 : 1;
      return Math.abs(q[i] - p[i]);
    }
  }
}

/** Which ends an angle is measured from, so it reads the corner the two lines make. Null when parallel. */
export function angleFlip(sketch: Sketch, refs: readonly string[]): [boolean, boolean] | null {
  const g = new Reader(sketch, placementOf(sketch));
  const [l1, l2] = refs.map((r) => g.line(r)) as [[Vec, Vec], [Vec, Vec]];
  const [u, v] = [sub(l1[1], l1[0]), sub(l2[1], l2[0])];
  const den = cross(u, v);
  if (Math.abs(den) < 1e-9 * len(u) * len(v)) return null;
  const t = cross(sub(l2[0], l1[0]), v) / den;
  const x: Vec = [l1[0][0] + u[0] * t, l1[0][1] + u[1] * t];
  // The axes run both ways, so they always read from the origin outward.
  const far = (id: string, l: [Vec, Vec]) => !isBuiltIn(id) && dist(x, l[0]) > dist(x, l[1]) + 1e-9;
  return [far(refs[0]!, l1), far(refs[1]!, l2)];
}

// ---- equations ----

/** Omit that keeps a union a union. */
type NoId<T> = T extends unknown ? Omit<T, 'id'> : never;

/** A driving constraint as equations: `errors` are all zero when it holds. */
export interface Rule {
  readonly id: string;
  /** Points and circles whose place or size it reads. */
  readonly points: readonly string[];
  readonly circles: readonly string[];
  /** mm for distances, radians for directions. */
  errors(at: Placement): number[];
  /** Its errors are angles, so meeting it means turning something. */
  readonly turns: boolean;
  /** The same thing for planegcs. Curve and point ids are used as its ids. */
  readonly gcs: readonly NoId<SketchPrimitive>[];
}

const TURNS: ReadonlySet<ConstraintKind> = new Set(['horizontal', 'vertical', 'parallel', 'perpendicular', 'angle'] as const);

/**
 * Turn a driving constraint into equations. Where there is more than one way
 * to satisfy it (which side of a line, inside or outside a circle) it keeps
 * the way the sketch is at `at`. `fixed` is where fixed things must stay.
 */
export function ruleFor(sketch: Sketch, c: Constraint, at: Placement, fixed: Placement, others: readonly Constraint[]): Rule {
  const [a, b, d] = c.refs as [string, string, string];
  const now = new Reader(sketch, at);
  const points = [...new Set(c.refs.flatMap((id) => refPoints(sketch, id)))];
  const circles = c.refs.filter((id) => sketch.curves[id]?.kind === 'circle');
  const rule = (errors: (g: Reader) => number[], ...gcs: NoId<SketchPrimitive>[]): Rule => ({
    id: c.id,
    points,
    circles,
    errors: (p) => errors(new Reader(sketch, p)),
    turns: TURNS.has(c.kind) && !(b !== undefined && (c.kind === 'horizontal' || c.kind === 'vertical')),
    gcs,
  });
  const type = (id: string) => refType(sketch, id);

  if (isDimension(c)) {
    const v = c.value!;
    switch (c.kind) {
      case 'radius':
      case 'diameter': {
        const r = c.kind === 'radius' ? v : v / 2;
        return rule((g) => [g.r(a) - r], { type: 'equal', param1: { o_id: a, prop: 'radius' }, param2: r });
      }
      case 'angle': {
        const [f1, f2] = c.flip ?? [false, false];
        const turn = (cross(now.dir(a, f1), now.dir(b, f2)) < 0 ? -v : v) / DEG;
        const [p, q] = [endIds(sketch, a, f1), endIds(sketch, b, f2)];
        return rule(
          (g) => {
            const [u, w] = [g.dir(a, f1), g.dir(b, f2)];
            const e = Math.atan2(cross(u, w), dot(u, w)) - turn;
            return [Math.atan2(Math.sin(e), Math.cos(e))];
          },
          { type: 'l2l_angle_pppp', l1p1_id: p[0], l1p2_id: p[1], l2p1_id: q[0], l2p2_id: q[1], angle: turn },
        );
      }
      case 'distance': {
        if (b !== undefined && type(b) === 'L') {
          // Point to line, or line to line measured from the second line's start.
          const [p, line] = type(a) === 'L' ? [endIds(sketch, b)[0], a] : [a, b];
          const s = now.side(now.p(p), line) < 0 ? -1 : 1;
          return rule((g) => [s * g.side(g.p(p), line) - v], { type: 'p2l_distance', p_id: p, l_id: line, distance: v });
        }
        const [p, q] = b === undefined ? endIds(sketch, a) : [a, b];
        return rule((g) => [dist(g.p(p), g.p(q)) - v], { type: 'p2p_distance', p1_id: p, p2_id: q, distance: v });
      }
      case 'distanceX':
      case 'distanceY': {
        const [p, q] = b === undefined ? endIds(sketch, a) : [a, b];
        const i = c.kind === 'distanceX' ? 0 : 1;
        const prop = i === 0 ? 'x' : 'y';
        const signed = now.p(q)[i] < now.p(p)[i] ? -v : v;
        return rule((g) => [g.p(q)[i] - g.p(p)[i] - signed], {
          type: 'difference',
          param1: { o_id: p, prop },
          param2: { o_id: q, prop },
          difference: signed,
        });
      }
    }
  }

  switch (c.kind) {
    case 'coincident':
      return rule((g) => [...sub(g.p(a), g.p(b))], { type: 'p2p_coincident', p1_id: a, p2_id: b });
    case 'concentric': {
      const [p, q] = [centerOf(sketch, a), centerOf(sketch, b)];
      return rule((g) => [...sub(g.p(p), g.p(q))], { type: 'p2p_coincident', p1_id: p, p2_id: q });
    }
    case 'pointOn':
      if (type(b) === 'L') return rule((g) => [g.side(g.p(a), b)], { type: 'point_on_line_pl', p_id: a, l_id: b });
      return rule(
        (g) => [dist(g.p(a), g.p(centerOf(sketch, b))) - g.r(b)],
        sketch.curves[b]!.kind === 'arc' ? { type: 'point_on_arc', p_id: a, a_id: b } : { type: 'point_on_circle', p_id: a, c_id: b },
      );
    case 'midpoint': {
      const [p, q] = endIds(sketch, b);
      return rule((g) => [...sub(mul([g.p(p)[0] + g.p(q)[0], g.p(p)[1] + g.p(q)[1]], 0.5), g.p(a))], {
        type: 'p2p_symmetric_ppp',
        p1_id: p,
        p2_id: q,
        p_id: a,
      });
    }
    case 'horizontal':
    case 'vertical': {
      const [p, q] = b === undefined ? endIds(sketch, a) : [a, b];
      const i = c.kind === 'horizontal' ? 1 : 0;
      // A line is turned by its angle, so it keeps its length. Two loose points just move level.
      const errors = b === undefined ? (g: Reader) => [skew(g.dir(a), i === 1 ? [1, 0] : [0, 1])] : (g: Reader) => [g.p(q)[i] - g.p(p)[i]];
      return rule(errors, { type: i === 1 ? 'horizontal_pp' : 'vertical_pp', p1_id: p, p2_id: q });
    }
    case 'parallel':
      return rule((g) => [skew(g.dir(a), g.dir(b))], { type: 'parallel', l1_id: a, l2_id: b });
    case 'perpendicular':
      return rule((g) => [offSquare(g.dir(a), g.dir(b))], { type: 'perpendicular_ll', l1_id: a, l2_id: b });
    case 'collinear': {
      const [p, q] = endIds(sketch, b);
      // An axis has no points of its own to put on the line, so put the line's ends on it.
      const [l, e] = isBuiltIn(b) ? [b, endIds(sketch, a)] : [a, [p, q] as [string, string]];
      return rule(
        (g) => [g.side(g.p(e[0]), l), g.side(g.p(e[1]), l)],
        { type: 'point_on_line_pl', p_id: e[0], l_id: l },
        { type: 'point_on_line_pl', p_id: e[1], l_id: l },
      );
    }
    case 'equal':
      if (type(a) === 'L') return rule((g) => [dist(...g.line(a)) - dist(...g.line(b))], { type: 'equal_length', l1_id: a, l2_id: b });
      return rule((g) => [g.r(a) - g.r(b)], { type: 'equal', param1: { o_id: a, prop: 'radius' }, param2: { o_id: b, prop: 'radius' } });
    case 'symmetric':
      return rule(
        (g) => {
          const [p, q] = [g.p(a), g.p(b)];
          return [g.side(mul([p[0] + q[0], p[1] + q[1]], 0.5), d), dot(sub(q, p), g.dir(d))];
        },
        { type: 'p2p_symmetric_ppl', p1_id: a, p2_id: b, l_id: d },
      );
    case 'fix': {
      const own = refPoints(sketch, a);
      const r = circles.length ? fixed.radii[a]! : null;
      return rule(
        (g) => [...own.flatMap((id) => [...sub(g.p(id), fixed.points[id]!)]), ...(r === null ? [] : [g.r(a) - r])],
        // The solver is told its points are fixed; only a circle's size is left to say.
        ...(r === null ? [] : [{ type: 'equal' as const, param1: { o_id: a, prop: 'radius' as const }, param2: r }]),
      );
    }
    case 'tangent':
      return tangentRule(sketch, a, b, now, others, rule);
  }
  throw new Error(`Unknown constraint ${(c as { kind?: unknown }).kind}`);
}

/** The points at a line's ends; the axes run from the origin to a point one unit along. */
export const AXIS_END = { [X_AXIS]: 'xAxis.end', [Y_AXIS]: 'yAxis.end' } as const;

function endIds(sketch: Sketch, line: string, flip = false): [string, string] {
  if (line === X_AXIS || line === Y_AXIS) return flip ? [AXIS_END[line], ORIGIN] : [ORIGIN, AXIS_END[line]];
  const c = sketch.curves[line]!;
  if (c.kind !== 'line') throw new Error(`${line} is not a line`);
  return flip ? [c.b, c.a] : [c.a, c.b];
}

function tangentRule(
  sketch: Sketch,
  a: string,
  b: string,
  now: Reader,
  others: readonly Constraint[],
  rule: (errors: (g: Reader) => number[], ...gcs: NoId<SketchPrimitive>[]) => Rule,
): Rule {
  const p = joint(sketch, a, b, others);
  if (p) {
    // Curves that meet at a point: compare their directions there. ("Distance
    // from centre to line = radius" has no slope at that spot, so the solver
    // can't use it.)
    const q = (id: string): { id: string; radial: boolean } => {
      const c = sketch.curves[id];
      if (!c) return { id: AXIS_END[id as typeof X_AXIS], radial: false };
      if (c.kind === 'line') return { id: c.a === p ? c.b : c.a, radial: false };
      if (c.kind === 'bezier') return { id: c.a === p ? c.c1 : c.c2, radial: false };
      return { id: c.center, radial: true };
    };
    const [qa, qb] = [q(a), q(b)];
    const along = (g: Reader, id: string): Vec => {
      if (id === AXIS_END[X_AXIS]) return [1, 0];
      if (id === AXIS_END[Y_AXIS]) return [0, 1];
      return unit(sub(g.p(id), g.p(p)));
    };
    if (qa.radial === qb.radial) {
      return rule((g) => [skew(along(g, qa.id), along(g, qb.id))], { type: 'point_on_line_ppp', p_id: p, lp1_id: qa.id, lp2_id: qb.id });
    }
    return rule((g) => [offSquare(along(g, qa.id), along(g, qb.id))], { type: 'perpendicular_pppp', l1p1_id: p, l1p2_id: qa.id, l2p1_id: p, l2p2_id: qb.id });
  }
  // Curves that met kept the order they were picked in; apart, the line comes first.
  if (refType(sketch, b) === 'L') [a, b] = [b, a];
  const cb = centerOf(sketch, b);
  if (refType(sketch, a) === 'L') {
    const s = now.side(now.p(cb), a) < 0 ? -1 : 1;
    return rule((g) => [s * g.side(g.p(cb), a) - g.r(b)], sketch.curves[b]!.kind === 'arc' ? { type: 'tangent_la', l_id: a, a_id: b } : { type: 'tangent_lc', l_id: a, c_id: b });
  }
  const ca = centerOf(sketch, a);
  const [d, ra, rb] = [dist(now.p(ca), now.p(cb)), now.r(a), now.r(b)];
  const inside = Math.abs(d - Math.abs(ra - rb)) < Math.abs(d - (ra + rb));
  return rule((g) => [dist(g.p(ca), g.p(cb)) - (inside ? Math.abs(g.r(a) - g.r(b)) : g.r(a) + g.r(b))], {
    type: 'tangent_circumf',
    p1_id: ca,
    p2_id: cb,
    rd1: { o_id: a, prop: 'radius' },
    rd2: { o_id: b, prop: 'radius' },
    internal: inside,
  });
}
