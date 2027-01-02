// Does anything but the cutting edge reach the wood? The shank starts where the
// cutting edge ends, and the collet nut sits where the bit goes into the
// machine. Both are checked against the wood standing before each part of a
// toolpath, which is never less than what is there when the bit comes by.

import type { Move } from '../moves';
import { coarser, gridAt, spread, type HeightGrid } from './heights';

export interface BitBody {
  /** The widest the bit cuts, mm. */
  readonly diameter: number;
  /** mm up from the tip that cuts. */
  readonly cutLength: number;
  readonly shank: number;
  readonly stickOut: number;
  readonly nut: number;
}

export interface Reach {
  /** The least cutting length and stick-out that keep the shank and the nut out of the wood, mm. */
  cutLength: number;
  stickOut: number;
}

/** Room kept beside the shank and nut, mm. */
const ROOM = 0.25;

/** Raise `need` to what these moves ask for, over this wood. */
export function reachFor(moves: readonly Move[], wood: HeightGrid, body: BitBody, need: Reach) {
  const coarse = coarser(wood, Math.max(1, Math.round(0.5 / wood.cell)));
  // Squares as high as their highest point, so the spread needs no more than half a square extra.
  // A shank no wider than the bit follows it down the slot the bit cut; only wood right above it counts.
  const slim = body.shank <= body.diameter + 0.05;
  const shankR = slim ? Math.max(0, body.shank / 2 - 3 * coarse.cell) : body.shank / 2 + ROOM - coarse.cell;
  const shank = spread(coarse, shankR);
  const nut = spread(coarse, body.nut / 2 + ROOM);
  const pad = Math.max(body.shank, body.nut) / 2 + 2 * coarse.cell;
  const look = (x: number, y: number, z: number) => {
    // Past the edge of the block, look from the nearest spot on it.
    const cx = Math.min(coarse.x0 + (coarse.nx - 1) * coarse.cell, Math.max(coarse.x0, x));
    const cy = Math.min(coarse.y0 + (coarse.ny - 1) * coarse.cell, Math.max(coarse.y0, y));
    const off = Math.hypot(x - cx, y - cy);
    if (off > pad) return;
    if (off <= shankR + coarse.cell) need.cutLength = Math.max(need.cutLength, gridAt(shank, cx, cy) - z);
    need.stickOut = Math.max(need.stickOut, gridAt(nut, cx, cy) - z);
  };
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i]!;
    if (m.kind === 'rapid') continue;
    const p = moves[i - 1] ?? m;
    const n = Math.max(1, Math.ceil(Math.hypot(m.x - p.x, m.y - p.y) / coarse.cell));
    for (let k = 1; k <= n; k++) look(p.x + ((m.x - p.x) * k) / n, p.y + ((m.y - p.y) * k) / n, p.z + ((m.z - p.z) * k) / n);
  }
}
