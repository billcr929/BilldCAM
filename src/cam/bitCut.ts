// Cutting the simulator's grid with each shape of bit. The one place that knows
// bit shapes for the cut; src/views/simView.ts has the picture of them.

import type { Tool } from '../core/model';
import type { BitShape } from './gcode';
import { cutLine, type P3, type SimGrid } from './sim';

export interface SimBit {
  readonly name: string;
  readonly type: BitShape;
  /** mm */
  readonly diameter: number;
  /** V-bits: the included angle, degrees. */
  readonly angle?: number;
  /** The job's own bit: its shank and collet nut are checked too. */
  readonly tool?: Tool;
}

/** How much the cutting surface climbs per mm out from the tip of a V-bit. */
export const vSlope = (angle: number) => 1 / Math.tan((angle * Math.PI) / 360);

/** Lower the grid where the bit's tip moves in a straight line from a to b. */
export function cutSegment(g: SimGrid, bit: SimBit, a: P3, b: P3) {
  const r = bit.diameter / 2;
  if (bit.type === 'flat') return cutLine(g, a, b, r);
  if (bit.type === 'ball') {
    const rise = (d: number) => r - Math.sqrt(Math.max(0, r * r - d * d));
    return cutShaped(g, a, b, r, rise, (off, m) => (Math.sqrt(Math.max(0, r * r - off * off)) * m) / Math.sqrt(1 + m * m));
  }
  const k = vSlope(bit.angle!);
  // Further out than this the cone is above the stock and touches nothing.
  const reach = Math.min(r, (g.top - Math.min(a[2], b[2])) / k);
  if (reach > 0) cutShaped(g, a, b, reach, (d) => d * k, (off, m) => (m < k ? (off * m) / Math.sqrt(k * k - m * m) : Infinity));
}

/**
 * `rise`: height of the bit's surface above its tip, d mm from its centre.
 * `contact`: for a move climbing m mm per mm (m ≥ 0) that passes `off` mm from
 * a spot, how far before the spot the bit is lowest over it.
 */
function cutShaped(g: SimGrid, a: P3, b: P3, r: number, rise: (d: number) => number, contact: (off: number, m: number) => number) {
  const low = Math.min(a[2], b[2]);
  if (low >= g.top) return;
  const { x0, y0, cell, nx, ny, h } = g;
  const i0 = Math.max(0, Math.ceil((Math.min(a[0], b[0]) - r - x0) / cell));
  const i1 = Math.min(nx - 1, Math.floor((Math.max(a[0], b[0]) + r - x0) / cell));
  const j0 = Math.max(0, Math.ceil((Math.min(a[1], b[1]) - r - y0) / cell));
  const j1 = Math.min(ny - 1, Math.floor((Math.max(a[1], b[1]) + r - y0) / cell));
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const flat = L < 1e-9;
  const ux = flat ? 1 : (b[0] - a[0]) / L;
  const uy = flat ? 0 : (b[1] - a[1]) / L;
  const m = flat ? 0 : (b[2] - a[2]) / L;
  const z0 = flat ? low : a[2];
  for (let j = j0; j <= j1; j++) {
    const py = y0 + j * cell - a[1];
    for (let i = i0; i <= i1; i++) {
      const c = j * nx + i;
      if (h[c]! <= low) continue;
      const px = x0 + i * cell - a[0];
      const along = px * ux + py * uy;
      const off = Math.abs(px * uy - py * ux);
      if (off > r) continue;
      const rim = Math.sqrt(r * r - off * off);
      const from = Math.max(0, along - rim);
      const to = Math.min(flat ? 0 : L, along + rim);
      if (from > to) continue;
      const u = m >= 0 ? contact(off, m) : -contact(off, -m);
      const t = Math.min(to, Math.max(from, along - u));
      const z = z0 + m * t + rise(Math.min(r, Math.hypot(t - along, off)));
      if (z < h[c]!) h[c] = z;
    }
  }
}
