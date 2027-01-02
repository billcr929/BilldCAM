// Small Clipper2 helpers shared by the CAM code. Everything is in Clipper units
// (micrometres, see solid.ts SCALE) so results never drift with rounding.

import {
  ClipType,
  EndType,
  FillRule,
  JoinType,
  PolyTree64,
  areaPaths,
  booleanOpWithPolyTree,
  difference,
  inflatePaths,
  ramerDouglasPeuckerPaths,
  intersect,
  union,
  type Paths64,
  type PolyPath64,
} from 'clipper2-ts';
import { AreaMemo, corners } from '../core/memo';
import { SCALE } from '../core/solid';

export { SCALE };
/** Areas smaller than this (mm²) count as nothing. */
export const MIN_AREA = 1e-3;
/** Largest gap (µm) between a true arc and its straight pieces in offsets: 0.005 mm, 0.0002". */
const ARC_TOL = 5;

export const areaMm2 = (p: Paths64) => Math.abs(areaPaths(p)) / (SCALE * SCALE);

/**
 * Answers already worked out. After an edit most of a job's areas are what they
 * were, and joining or offsetting them is most of the work of planning it.
 * What comes back is shared: never change it in place.
 */
const memo = new AreaMemo(4_000_000);
const known = (op: string, areas: readonly Paths64[], work: () => Paths64) => memo.ask(op, areas, work, corners);

/** An answer of any kind worked out from areas and the numbers in `op`, remembered with the rest. `sizeOf` counts its points. */
export const rememberFor = <R>(op: string, areas: readonly Paths64[], work: () => R, sizeOf: (r: R) => number): R => memo.ask(op, areas, work, sizeOf);

export const unite = (a: Paths64, b: Paths64 = []) => known('unite', [a, b], () => union(a, b, FillRule.NonZero));
export const minus = (a: Paths64, b: Paths64) => known('minus', [a, b], () => difference(a, b, FillRule.NonZero));
export const meet = (a: Paths64, b: Paths64) => known('meet', [a, b], () => intersect(a, b, FillRule.NonZero));

/** Grow (mm > 0) or shrink (mm < 0) closed areas, with round corners. */
export function offset(p: Paths64, mm: number): Paths64 {
  if (mm === 0) return p;
  return known(`offset ${mm}`, [p], () => inflatePaths(p, mm * SCALE, JoinType.Round, EndType.Polygon, 2, ARC_TOL));
}

/** The band a round tool of radius r sweeps when its centre follows closed loops. */
export function sweptByLoops(loops: Paths64, r: number): Paths64 {
  return known(`loops ${r}`, [loops], () => inflatePaths(loops, r * SCALE, JoinType.Round, EndType.Joined, 2, ARC_TOL));
}

/** The band swept along open polylines. */
export function sweptByLines(lines: Paths64, r: number): Paths64 {
  return known(`lines ${r}`, [lines], () => inflatePaths(lines, r * SCALE, JoinType.Round, EndType.Round, 2, ARC_TOL));
}

/** Each separate piece of an area: one outline with its holes. Islands in holes are pieces of their own. */
export function pieces(p: Paths64): readonly Paths64[] {
  return memo.ask('pieces', [p], () => findPieces(p), (r) => r.reduce((n, a) => n + corners(a), 0));
}

function findPieces(p: Paths64): Paths64[] {
  const tree = new PolyTree64();
  booleanOpWithPolyTree(ClipType.Union, p, [], tree, FillRule.NonZero);
  const out: Paths64[] = [];
  const walk = (node: PolyPath64) => {
    for (let i = 0; i < node.count; i++) {
      const outer = node.child(i);
      const piece: Paths64 = [outer.poly ?? []];
      for (let j = 0; j < outer.count; j++) {
        const hole = outer.child(j);
        piece.push(hole.poly ?? []);
        walk(hole);
      }
      out.push(piece);
    }
  };
  walk(tree);
  return out;
}

/** Centre of the bounding box, mm. */
export function centre(p: Paths64): [number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const path of p)
    for (const q of path) {
      minX = Math.min(minX, q.x);
      minY = Math.min(minY, q.y);
      maxX = Math.max(maxX, q.x);
      maxY = Math.max(maxY, q.y);
    }
  return [(minX + maxX) / 2 / SCALE, (minY + maxY) / 2 / SCALE];
}

export function rectPaths(minX: number, minY: number, maxX: number, maxY: number): Paths64 {
  const s = (v: number) => Math.round(v * SCALE);
  return [
    [
      { x: s(minX), y: s(minY) },
      { x: s(maxX), y: s(minY) },
      { x: s(maxX), y: s(maxY) },
      { x: s(minX), y: s(maxY) },
    ],
  ];
}

/** Drop points that sit within 0.005 mm of a straight line through their neighbours. */
export function simplifyLoops(p: Paths64): Paths64 {
  return known('simplify', [p], () => ramerDouglasPeuckerPaths(p, ARC_TOL).filter((path) => path.length >= 3));
}
