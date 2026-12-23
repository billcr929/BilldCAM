// Grids of heights for 3D carving: the model from above for roughing, and the
// wood that is left as toolpaths cut it.

import type { Cutter } from './cutter';
import { touches, type Mesh } from './drop';

export interface Rect {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface HeightGrid {
  /** Middle of the first square, and the size of a square, mm. */
  readonly x0: number;
  readonly y0: number;
  readonly cell: number;
  readonly nx: number;
  readonly ny: number;
  readonly h: Float32Array;
}

export function makeGrid(r: Rect, cell: number, fill: number): HeightGrid {
  const nx = Math.max(1, Math.ceil((r.maxX - r.minX) / cell - 1e-9));
  const ny = Math.max(1, Math.ceil((r.maxY - r.minY) / cell - 1e-9));
  return { x0: r.minX + cell / 2, y0: r.minY + cell / 2, cell, nx, ny, h: new Float32Array(nx * ny).fill(fill) };
}

/** Value of the square holding (x, y); -Infinity outside the grid. */
export function gridAt(g: HeightGrid, x: number, y: number): number {
  const i = Math.round((x - g.x0) / g.cell);
  const j = Math.round((y - g.y0) / g.cell);
  return i < 0 || j < 0 || i >= g.nx || j >= g.ny ? -Infinity : g.h[j * g.nx + i]!;
}

/**
 * The model from above. Each square holds a height the model doesn't pass
 * anywhere in that square, so what is worked out from it always errs on the
 * side of leaving wood. -Infinity where there is no model.
 */
export function heightsAbove(m: Mesh, r: Rect, cell: number): HeightGrid {
  const g = makeGrid(r, cell, -Infinity);
  const { verts: v, tris: t } = m;
  const { nx, ny, h } = g;
  const [ox, oy] = [g.x0 - cell / 2, g.y0 - cell / 2];
  for (let f = 0; f < t.length; f += 3) {
    const [a, b, c] = [t[f]! * 3, t[f + 1]! * 3, t[f + 2]! * 3];
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = [v[a]!, v[a + 1]!, v[a + 2]!, v[b]!, v[b + 1]!, v[b + 2]!, v[c]!, v[c + 1]!, v[c + 2]!];
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - ox) / cell - 1e-6));
    const i1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - ox) / cell + 1e-6));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by, cy) - oy) / cell - 1e-6));
    const j1 = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - oy) / cell + 1e-6));
    if (i0 > i1 || j0 > j1) continue;
    const top = Math.max(az, bz, cz);
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const one = i0 === i1 && j0 === j1;
    // How the face climbs, to know how high it gets inside each square.
    const slanted = !one && Math.abs(area) > 1e-9;
    const gx = slanted ? ((bz - az) * (cy - ay) - (cz - az) * (by - ay)) / area : 0;
    const gy = slanted ? ((cz - az) * (bx - ax) - (bz - az) * (cx - ax)) / area : 0;
    const half = ((Math.abs(gx) + Math.abs(gy)) * cell) / 2;
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const k = j * nx + i;
        if (h[k]! >= top) continue;
        if (!one && !touches(ax, ay, bx, by, cx, cy, ox + i * cell, oy + j * cell, cell)) continue;
        const z = slanted ? Math.min(top, az + gx * (g.x0 + i * cell - ax) + gy * (g.y0 + j * cell - ay) + half) : top;
        if (z > h[k]!) h[k] = z;
      }
  }
  return g;
}

/** Every square takes the highest value within `r` mm of anywhere in it. */
export function spread(g: HeightGrid, r: number): HeightGrid {
  const { nx, ny, cell, h } = g;
  const reach = r / cell + Math.SQRT2;
  const out = new Float32Array(nx * ny).fill(-Infinity);
  const rows = Math.floor(reach);
  // Rows with the same half width share one sliding maximum.
  const byWidth = new Map<number, number[]>();
  for (let d = -rows; d <= rows; d++) {
    const w = Math.floor(Math.sqrt(Math.max(0, reach * reach - d * d)));
    byWidth.set(w, [...(byWidth.get(w) ?? []), d]);
  }
  const queue = new Int32Array(nx);
  const slid = new Float32Array(nx);
  for (const [w, offsets] of byWidth)
    for (let j = 0; j < ny; j++) {
      const row = j * nx;
      let head = 0;
      let tail = 0;
      let next = 0;
      for (let i = 0; i < nx; i++) {
        for (; next < nx && next <= i + w; next++) {
          while (tail > head && h[row + queue[tail - 1]!]! <= h[row + next]!) tail--;
          queue[tail++] = next;
        }
        while (queue[head]! < i - w) head++;
        slid[i] = h[row + queue[head]!]!;
      }
      for (const d of offsets) {
        const to = j + d;
        if (to < 0 || to >= ny) continue;
        const base = to * nx;
        for (let i = 0; i < nx; i++) if (slid[i]! > out[base + i]!) out[base + i] = slid[i]!;
      }
    }
  return { ...g, h: out };
}

/** A coarser grid, each square as high as the highest it covers. */
export function coarser(g: HeightGrid, k: number): HeightGrid {
  if (k <= 1) return g;
  const nx = Math.ceil(g.nx / k);
  const ny = Math.ceil(g.ny / k);
  const h = new Float32Array(nx * ny).fill(-Infinity);
  for (let j = 0; j < g.ny; j++)
    for (let i = 0; i < g.nx; i++) {
      const to = Math.floor(j / k) * nx + Math.floor(i / k);
      const z = g.h[j * g.nx + i]!;
      if (z > h[to]!) h[to] = z;
    }
  const cell = g.cell * k;
  return { x0: g.x0 - g.cell / 2 + cell / 2, y0: g.y0 - g.cell / 2 + cell / 2, cell, nx, ny, h };
}

type P3 = readonly [number, number, number];

/** Lower the wood where a bit moves in a straight line from a to b. */
export function cutAlong(g: HeightGrid, a: P3, b: P3, c: Cutter) {
  const { r } = c;
  const { cell, nx, ny, x0, y0, h } = g;
  const i0 = Math.max(0, Math.ceil((Math.min(a[0], b[0]) - r - x0) / cell));
  const i1 = Math.min(nx - 1, Math.floor((Math.max(a[0], b[0]) + r - x0) / cell));
  const j0 = Math.max(0, Math.ceil((Math.min(a[1], b[1]) - r - y0) / cell));
  const j1 = Math.min(ny - 1, Math.floor((Math.max(a[1], b[1]) + r - y0) / cell));
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const L = Math.sqrt(dx * dx + dy * dy);
  const low = Math.min(a[2], b[2]);
  const m = L > 1e-9 ? (b[2] - a[2]) / L : 0;
  const r2 = r * r;
  for (let j = j0; j <= j1; j++) {
    const py = y0 + j * cell - a[1];
    for (let i = i0; i <= i1; i++) {
      const k = j * nx + i;
      if (h[k]! <= low) continue;
      const px = x0 + i * cell - a[0];
      let z: number;
      if (L <= 1e-9) {
        const d2 = px * px + py * py;
        if (d2 > r2) continue;
        z = low + c.rise(Math.sqrt(d2));
      } else {
        const along = (px * dx + py * dy) / L;
        const off = Math.abs(px * dy - py * dx) / L;
        if (off > r) continue;
        // The bit's centre passes this square from `along - rim` to `along + rim`; the lowest it leaves the
        // wood is where the bit, seen from the square, would touch an edge of the same slope.
        const rim = Math.sqrt(r2 - off * off);
        const lo = Math.max(0, along - rim);
        const hi = Math.min(L, along + rim);
        if (lo > hi) continue;
        const u = m >= 0 ? c.edgeContact(off, m) : -c.edgeContact(off, -m);
        const at = Math.min(hi, Math.max(lo, along - u));
        z = a[2] + m * at + c.rise(Math.min(r, Math.sqrt(off * off + (along - at) * (along - at))));
      }
      if (z < h[k]!) h[k] = z;
    }
  }
}

/** The lowest a bit can go at (x, y) without touching the wood, or coming within `room` mm of it sideways. */
export function restOn(g: HeightGrid, x: number, y: number, c: Cutter, floor: number, room = 0): number {
  const r = c.r + room;
  const { cell, nx, ny, x0, y0, h } = g;
  const i0 = Math.max(0, Math.ceil((x - r - x0) / cell));
  const i1 = Math.min(nx - 1, Math.floor((x + r - x0) / cell));
  const j0 = Math.max(0, Math.ceil((y - r - y0) / cell));
  const j1 = Math.min(ny - 1, Math.floor((y + r - y0) / cell));
  let best = floor;
  for (let j = j0; j <= j1; j++) {
    const dy = y0 + j * cell - y;
    for (let i = i0; i <= i1; i++) {
      const top = h[j * nx + i]!;
      if (top <= best) continue;
      const dx = x0 + i * cell - x;
      const d2 = dx * dx + dy * dy;
      if (d2 > r * r) continue;
      const z = top - c.rise(Math.max(0, Math.sqrt(d2) - room));
      if (z > best) best = z;
    }
  }
  return best;
}
