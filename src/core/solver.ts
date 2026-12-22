// The only file that talks to planegcs, FreeCAD's sketch solver. Everything
// else sees one function: solve(). It starts from the same clean state every
// time, so the same sketch and constraints always give the same answer.

import { Algorithm, make_gcs_wrapper, type GcsWrapper, type SketchPrimitive } from '@salusoft89/planegcs';
import { AXIS_END, type Placement, type Rule } from './constraints';
import { angleOf, ccwSweep, dist, type Vec } from './geometry';

import { ORIGIN, X_AXIS, Y_AXIS, type SketchCurve } from './model';
import { nearest } from './nearest';
import { MIN_LENGTH } from './sketchCommands';

let gcs: GcsWrapper | null = null;
let loading: Promise<void> | null = null;

/** Load planegcs once. The app passes the address of its .wasm file; tests don't need to. */
export function loadSolver(wasmUrl?: string): Promise<void> {
  loading ??= make_gcs_wrapper(wasmUrl).then((g) => {
    g.debug_mode = 0; // no solver chatter in the console
    gcs = g;
  });
  return loading;
}

export const solverReady = (): boolean => gcs !== null;

export interface Problem {
  readonly curves: readonly SketchCurve[];
  /** Where to start looking. */
  readonly start: Placement;
  /** Points that may not move at all. */
  readonly fixed: ReadonlySet<string>;
  readonly rules: readonly Rule[];
  /** Places points should end up as near to as the rules allow, such as a corner being dragged. Other points try to stay put, but give way to these. */
  readonly wish: ReadonlyMap<string, Vec>;
}

/** How far off a solved rule may be: mm, or radians. */
export const TOLERANCE = 1e-7;

export function holds(curves: readonly SketchCurve[], rules: readonly Rule[], at: Placement): boolean {
  const ok = (e: number) => Math.abs(e) <= TOLERANCE;
  for (const c of curves) {
    if (c.kind !== 'arc') continue;
    const center = at.points[c.center]!;
    if (!ok(dist(center, at.points[c.start]!) - dist(center, at.points[c.end]!))) return false;
  }
  return rules.every((r) => r.errors(at).every(ok));
}

/** Has anything shrunk to nothing? */
function collapsed(curves: readonly SketchCurve[], at: Placement): boolean {
  const short = (a: string, b: string) => dist(at.points[a]!, at.points[b]!) < MIN_LENGTH;
  return curves.some((c) => {
    if (c.kind === 'circle') return at.radii[c.id]! < MIN_LENGTH;
    if (c.kind === 'line') return short(c.a, c.b);
    return c.kind === 'arc' && (short(c.center, c.start) || short(c.start, c.end));
  });
}

/** Move the points until every rule holds. Null when there is no such place, or it can't be found. */
export function solve(p: Problem): Placement | null {
  const good = (at: Placement | null) => (at && !collapsed(p.curves, at) && holds(p.curves, p.rules, at) ? at : null);
  // First the nearest place to where things are and are wanted, then planegcs from there to make it exact.
  const near = nearest(p);
  if (near && p.wish.size) {
    // If the rules let the wishes come true, make them come true to the last digit.
    const pinned = { points: { ...near.points, ...Object.fromEntries(p.wish) }, radii: near.radii };
    const at = good(run({ ...p, fixed: new Set([...p.fixed, ...p.wish.keys()]) }, pinned, Algorithm.DogLeg));
    if (at) return at;
  }
  // The methods get stuck in different places, so what one can't find another often can.
  for (const method of [Algorithm.DogLeg, Algorithm.LevenbergMarquardt, Algorithm.BFGS]) {
    for (const from of near ? [near, p.start] : [p.start]) {
      const at = good(run(p, from, method));
      if (at) return at;
    }
  }
  return null;
}

function run(p: Problem, start: Placement, method: Algorithm): Placement | null {
  if (!gcs) throw new Error('Solver is not loaded');
  const g = gcs;
  g.clear_data();
  let n = 0;
  const push = (prim: object) => g.push_primitive({ id: `rule${n++}`, ...prim } as SketchPrimitive);
  try {
    push({ id: ORIGIN, type: 'point', x: 0, y: 0, fixed: true });
    push({ id: AXIS_END[X_AXIS], type: 'point', x: 1, y: 0, fixed: true });
    push({ id: AXIS_END[Y_AXIS], type: 'point', x: 0, y: 1, fixed: true });
    push({ id: X_AXIS, type: 'line', p1_id: ORIGIN, p2_id: AXIS_END[X_AXIS] });
    push({ id: Y_AXIS, type: 'line', p1_id: ORIGIN, p2_id: AXIS_END[Y_AXIS] });
    for (const [id, [x, y]] of Object.entries(start.points)) push({ id, type: 'point', x, y, fixed: p.fixed.has(id) });
    for (const c of p.curves) {
      if (c.kind === 'line') push({ id: c.id, type: 'line', p1_id: c.a, p2_id: c.b });
      else if (c.kind === 'circle') push({ id: c.id, type: 'circle', c_id: c.center, radius: start.radii[c.id]! });
      else if (c.kind === 'arc') {
        const center = start.points[c.center]!;
        const a0 = angleOf(center, start.points[c.start]!);
        push({
          id: c.id,
          type: 'arc',
          c_id: c.center,
          start_id: c.start,
          end_id: c.end,
          start_angle: a0,
          end_angle: a0 + ccwSweep(a0, angleOf(center, start.points[c.end]!)),
          radius: dist(center, start.points[c.start]!),
        });
        push({ type: 'arc_rules', a_id: c.id });
      }
    }
    for (const r of p.rules) for (const prim of r.gcs) push(prim);
    g.solve(method);
    g.apply_solution();
    const points: Record<string, Vec> = {};
    const radii: Record<string, number> = {};
    for (const id of Object.keys(start.points)) {
      const q = g.sketch_index.get_sketch_point(id);
      if (!Number.isFinite(q.x) || !Number.isFinite(q.y)) return null;
      points[id] = p.fixed.has(id) ? start.points[id]! : [q.x, q.y];
    }
    for (const id of Object.keys(start.radii)) {
      const r = g.sketch_index.get_sketch_circle(id).radius;
      if (!(r > 0)) return null;
      radii[id] = r;
    }
    return { points, radii };
  } finally {
    g.clear_data();
  }
}
