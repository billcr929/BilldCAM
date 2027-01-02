// 3D roughing: an end mill clears the wood above the model in flat layers,
// staying `leave` mm away from it everywhere. Each layer is a pocket (rings,
// ramping in, climb or conventional), cut by the same code as other pockets.

import { ramerDouglasPeuckerPaths, type Paths64 } from 'clipper2-ts';
import { MIN_AREA, SCALE, areaMm2, meet, offset, unite } from '../clip';
import { MoveList, passDepths, type Move } from '../moves';
import { pocket } from '../pocket';
import type { Ramp } from '../ramp';
import { heightsAbove, spread, type HeightGrid, type Rect } from './heights';
import { meshBounds, type Mesh } from './drop';

export interface RoughSpec {
  /** Bit radius, stepover and pass depth, mm. */
  readonly r: number;
  readonly stepover: number;
  readonly stepdown: number;
  readonly leave: number;
  readonly climb: boolean;
  readonly ramp: Ramp | null;
}

export interface CarveArea {
  /** The model being carved. */
  readonly own: Mesh;
  /** Every model on the stock: none of them may be cut into. */
  readonly all: Mesh;
  readonly area: 'outline' | 'box';
  /** Stock top, and how deep the carving may go, model heights. */
  readonly top: number;
  readonly floor: number;
  readonly safe: number;
}

export const grown = (r: Rect, by: number): Rect => ({ minX: r.minX - by, minY: r.minY - by, maxX: r.maxX + by, maxY: r.maxY + by });

/** A grid cell fine enough for the bit, but no more than `most` cells in all. */
export function cellFor(r: Rect, want: number, most: number): number {
  return Math.max(want, Math.sqrt(((r.maxX - r.minX) * (r.maxY - r.minY)) / most));
}

/** The roughing moves, or why there are none. `layer` gets each layer's moves and height as it is done. */
export function roughMoves(a: CarveArea, s: RoughSpec, layer?: (moves: readonly Move[], z: number) => void): { moves: readonly Move[] } | string {
  const box = meshBounds(a.own);
  const cell = cellFor(grown(box, 3 * s.r), Math.max(0.1, Math.min(0.5, s.r / 8)), 1.5e6);
  // How far past the model's edge the bit's centre goes: enough to pass it with the wood to leave, and a little room.
  const past = s.r + s.leave + Math.max(4 * cell, s.r / 4);
  // The grid reaches a bit's radius further, to see a model standing beside this one.
  const rect = grown(box, past + s.r + s.leave + 4 * cell);
  const heights = spread(heightsAbove(a.all, rect, cell), s.r + s.leave);
  const inside = a.area === 'box' ? null : spread(heightsAbove(a.own, rect, cell), past);
  const edge = grown(box, past);
  const lowest = a.floor + s.leave;
  const out = new MoveList(a.safe, a.top);
  let before: Paths64 | null = null;
  let prev = a.top;
  let any = false;
  for (const z of passDepths(a.top, lowest, s.stepdown)) {
    let centres = layerArea(heights, z - s.leave, inside, edge);
    // Never outside what the layer above cleared.
    if (before) centres = meet(centres, before);
    if (areaMm2(centres) < MIN_AREA) break;
    const start = out.moves.length;
    const err = pocket(centres, prev, z, { r: s.r, stepover: s.stepover, stepdown: s.stepdown, climb: s.climb, ramp: s.ramp, clear: prev, centres }, out, [z]);
    if (err) return err;
    any = true;
    layer?.(out.moves.slice(start), z);
    before = centres;
    prev = z;
  }
  return any ? { moves: out.moves } : 'Nothing to rough: the bit doesn’t fit, or there is no wood above the model';
}

/** Where the bit's centre can be with its tip at z, a little inside the squares that allow it, with smooth edges. */
function layerArea(g: HeightGrid, z: number, inside: HeightGrid | null, edge: Rect): Paths64 {
  const rects: Paths64 = [];
  const mm = (v: number) => Math.round(v * SCALE);
  const half = g.cell / 2;
  for (let j = 0; j < g.ny; j++) {
    const y = g.y0 + j * g.cell;
    if (y < edge.minY || y > edge.maxY) continue;
    let from = -1;
    for (let i = 0; i <= g.nx; i++) {
      const k = j * g.nx + i;
      const x = g.x0 + i * g.cell;
      const ok = i < g.nx && g.h[k]! <= z && x >= edge.minX && x <= edge.maxX && (!inside || inside.h[k]! > -Infinity);
      if (ok && from < 0) from = i;
      if (!ok && from >= 0) {
        const [x0, x1, y0, y1] = [mm(g.x0 + from * g.cell - half), mm(x - half), mm(y - half), mm(y + half)];
        rects.push([{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]);
        from = -1;
      }
    }
  }
  if (rects.length === 0) return [];
  // Off the stair steps the squares make: in by most of a square, and only ever inward.
  const stairs = unite(rects);
  return meet(ramerDouglasPeuckerPaths(offset(offset(stairs, -1.5 * g.cell), 0.5 * g.cell), 0.4 * g.cell * SCALE), stairs);
}
