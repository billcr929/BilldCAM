// The board the simulator cuts, in the G-code's own coordinates. A file from
// another program doesn't say what board it is for, so it is estimated from
// where the file cuts, for the user to check and correct.

import type { SimBit } from './bitCut';
import type { SimGrid } from './sim';
import type { GcodeMotion } from './gcode';
import type { SimTile } from './playback';

export interface SimStock {
  readonly width: number;
  readonly length: number;
  readonly thickness: number;
  /** Where the zero is from the board's front left corner, mm. */
  readonly zeroX: number;
  readonly zeroY: number;
  readonly zZero: 'top' | 'bottom';
}

export interface StockSides {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly bottom: number;
  readonly top: number;
}

export function stockSides(s: SimStock): StockSides {
  return {
    minX: -s.zeroX,
    minY: -s.zeroY,
    maxX: s.width - s.zeroX,
    maxY: s.length - s.zeroY,
    bottom: s.zZero === 'top' ? -s.thickness : 0,
    top: s.zZero === 'top' ? 0 : s.thickness,
  };
}

/** The board a grid was made for. */
export const gridSides = (g: SimGrid): StockSides => ({ minX: g.x0 - g.cell / 2, minY: g.y0 - g.cell / 2, maxX: g.x0 + (g.nx - 0.5) * g.cell, maxY: g.y0 + (g.ny - 0.5) * g.cell, bottom: g.bottom, top: g.top });

/** Square size of the simulated board's grid: fine enough for detail, few enough to stay smooth. */
export function gridCell(s: StockSides): number {
  return Math.max(0.1, Math.sqrt(((s.maxX - s.minX) * (s.maxY - s.minY)) / 700_000), Math.max(s.maxX - s.minX, s.maxY - s.minY) / 4000);
}

interface Extent {
  min: [number, number, number];
  max: [number, number, number];
}

/** Everything the files cut, out to the sides of the bits; null when they cut nothing. */
export function cutExtent(files: readonly { readonly motion: GcodeMotion; readonly bits: readonly Partial<SimBit>[]; readonly tile?: SimTile }[]): Extent | null {
  const out: Extent = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const { motion: m, bits, tile } of files)
    for (let n = 0; n < m.speed.length; n++) {
      if (m.speed[n]! < 0) continue;
      const r = (bits[m.tool[n]!]?.diameter ?? 0) / 2;
      for (let i = 0; i < 6; i++) {
        // A plunge starts up in the air, so only where moves end says how high the wood is.
        if (i === 2) continue;
        const a = i % 3;
        const pad = a === 2 ? 0 : r;
        const p = m.path[n * 6 + i]! + (tile && a < 2 ? (a === 0 ? tile.x : tile.y) : 0);
        if (p - pad < out.min[a]!) out.min[a] = p - pad;
        if (p + pad > out.max[a]!) out.max[a] = p + pad;
      }
    }
  return Number.isFinite(out.min[0]) ? out : null;
}

/** A board the files could be for. */
export function guessStock(e: Extent): SimStock {
  const [w, l] = [e.max[0] - e.min[0], e.max[1] - e.min[1]];
  // Zero in the middle of what is cut means the middle of the board; zero just outside a corner, that corner.
  const middle = Math.abs(e.min[0] + e.max[0]) < 0.1 * w && Math.abs(e.min[1] + e.max[1]) < 0.1 * l;
  const side = (min: number, max: number) => {
    const half = Math.max(-min, max);
    if (middle) return { size: 2 * half, zero: half };
    // The same room past the far side as the zero leaves on the near one.
    return min >= 0 ? { size: max + min, zero: 0 } : { size: max - min, zero: -min };
  };
  const x = side(e.min[0], e.max[0]);
  const y = side(e.min[1], e.max[1]);
  const top = e.min[2] < -1e-6;
  return {
    width: x.size,
    length: y.size,
    thickness: Math.max(1, top ? -e.min[2] : e.max[2]),
    zeroX: x.zero,
    zeroY: y.zero,
    zZero: top ? 'top' : 'bottom',
  };
}
