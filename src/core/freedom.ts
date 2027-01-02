// What can still move. Works out from the slopes of the equations which points
// and circles are pinned down, so the sketch can show what is fully defined,
// and whether a new constraint would add anything.

import type { Placement, Rule } from './constraints';
import type { SketchCurve } from './model';
import { slopes } from './slopes';

const TINY = 1e-6; // a slope this small, on rows scaled to length 1, is zero

export interface Freedom {
  /** Number of ways the geometry can still move. 0 is fully defined. */
  readonly dof: number;
  /** Points and circles that can still move or change size. */
  readonly free: ReadonlySet<string>;
}

export function freedom(curves: readonly SketchCurve[], at: Placement, rules: readonly Rule[], fixed: ReadonlySet<string>): Freedom {
  const { unknowns, rows } = slopes(curves, at, rules, fixed);
  const pivots = reduce(rows, unknowns.length);
  const free = new Set<string>();
  const pivotCols = new Set(pivots.map((p) => p.col));
  unknowns.forEach((u, j) => {
    if (!pivotCols.has(j)) free.add(u.id);
  });
  for (const { row, col } of pivots) {
    // A pinned unknown stands alone in its row; anything else in it can still push it about.
    if (row.some((v, j) => j !== col && Math.abs(v) > TINY)) free.add(unknowns[col]!.id);
  }
  return { dof: unknowns.length - pivots.length, free };
}

/** Would `rule` pin down anything the other rules leave open? */
export function addsAnything(curves: readonly SketchCurve[], at: Placement, rules: readonly Rule[], rule: Rule, fixed: ReadonlySet<string>): boolean {
  const rank = (rs: readonly Rule[]) => {
    const { unknowns, rows } = slopes(curves, at, rs, fixed);
    return reduce(rows, unknowns.length).length;
  };
  return rank([...rules, rule]) > rank(rules);
}

/** Gauss-Jordan with full pivoting. Returns the rows that say something, each solved for one unknown. */
function reduce(rows: readonly Float64Array[], n: number): { row: Float64Array; col: number }[] {
  const left = rows.map((r) => Float64Array.from(r));
  const done: { row: Float64Array; col: number }[] = [];
  while (left.length) {
    let [bi, bj, best] = [-1, -1, TINY];
    left.forEach((row, i) => {
      for (let j = 0; j < n; j++) if (Math.abs(row[j]!) > best) [bi, bj, best] = [i, j, Math.abs(row[j]!)];
    });
    if (bi < 0) break;
    const [pivot] = left.splice(bi, 1) as [Float64Array];
    const k = pivot[bj]!;
    for (let j = 0; j < n; j++) pivot[j]! /= k;
    for (const row of [...left, ...done.map((d) => d.row)]) {
      const f = row[bj]!;
      if (f === 0) continue;
      for (let j = 0; j < n; j++) row[j]! -= f * pivot[j]!;
      row[bj] = 0;
    }
    done.push({ row: pivot, col: bj });
  }
  return done;
}
