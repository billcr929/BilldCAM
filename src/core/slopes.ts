// How the constraint equations change as points move: measured by nudging each
// point a hair either way.

import type { Placement, Rule } from './constraints';
import { dist } from './geometry';
import type { SketchCurve } from './model';

const STEP = 1e-5; // mm

/** One unknown: a point's x or y, or a circle's radius. */
export interface Unknown {
  readonly id: string;
  readonly axis: 0 | 1 | null;
}

export interface Slopes {
  readonly unknowns: readonly Unknown[];
  /** One row per equation, scaled to length 1. Equations with no slope here are left out. */
  readonly rows: readonly Float64Array[];
  /** How far off each row is, with the same scaling. */
  readonly errors: readonly number[];
}

export function slopes(curves: readonly SketchCurve[], at: Placement, rules: readonly Rule[], fixed: ReadonlySet<string>): Slopes {
  const unknowns: Unknown[] = [];
  const where = new Map<string, number>();
  for (const id of Object.keys(at.points)) {
    if (fixed.has(id)) continue;
    where.set(id, unknowns.length);
    unknowns.push({ id, axis: 0 }, { id, axis: 1 });
  }
  for (const id of Object.keys(at.radii)) {
    where.set(id, unknowns.length);
    unknowns.push({ id, axis: null });
  }

  // One working copy, nudged and put back, rather than a fresh copy for every unknown.
  const points = { ...at.points };
  const radii = { ...at.radii };
  const nudged = (u: Unknown, d: number, read: (p: Placement) => number[]): number[] => {
    if (u.axis === null) radii[u.id] = at.radii[u.id]! + d;
    else {
      const [x, y] = at.points[u.id]!;
      points[u.id] = u.axis === 0 ? [x + d, y] : [x, y + d];
    }
    const out = read({ points, radii });
    if (u.axis === null) radii[u.id] = at.radii[u.id]!;
    else points[u.id] = at.points[u.id]!;
    return out;
  };
  const rows: Float64Array[] = [];
  const errors: number[] = [];
  const addRows = (ids: readonly string[], read: (p: Placement) => number[]) => {
    const off = read(at);
    const own = off.map(() => new Float64Array(unknowns.length));
    for (const id of ids) {
      const first = where.get(id);
      if (first === undefined) continue;
      for (let j = first; j < unknowns.length && unknowns[j]!.id === id; j++) {
        const hi = nudged(unknowns[j]!, STEP, read);
        const lo = nudged(unknowns[j]!, -STEP, read);
        own.forEach((row, i) => (row[j] = (hi[i]! - lo[i]!) / (2 * STEP)));
      }
    }
    own.forEach((row, i) => {
      const l = Math.hypot(...row);
      if (l < 1e-9) return;
      rows.push(row.map((v) => v / l));
      errors.push(off[i]! / l);
    });
  };
  for (const c of curves) {
    if (c.kind === 'arc') addRows([c.center, c.start, c.end], (p) => [dist(p.points[c.center]!, p.points[c.start]!) - dist(p.points[c.center]!, p.points[c.end]!)]);
  }
  for (const r of rules) addRows([...r.points, ...r.circles], r.errors);
  return { unknowns, rows, errors };
}
