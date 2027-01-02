// How low can the bit go at a given spot before it touches the 3D model?
// This is worked out exactly against the model's own triangles (faces, edges
// and corners), not against a grid of heights, so a finishing pass has no grid
// marks in it and never goes below the model.
//
// Only the model as seen from above counts. Which way a face points doesn't
// matter, so flipped faces in a file change nothing here.

import type { Cutter } from './cutter';

/** Triangles as shared points: x, y, z per point, and three point numbers per triangle. */
export interface Mesh {
  readonly verts: Float32Array;
  readonly tris: Uint32Array;
}

export interface Bounds {
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
}

export function meshBounds(m: Mesh): Bounds {
  let [minX, minY, minZ] = [Infinity, Infinity, Infinity];
  let [maxX, maxY, maxZ] = [-Infinity, -Infinity, -Infinity];
  const v = m.verts;
  for (let i = 0; i < v.length; i += 3) {
    const x = v[i]!;
    const y = v[i + 1]!;
    const z = v[i + 2]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

/** Several models as one. */
export function joinMeshes(list: readonly Mesh[]): Mesh {
  if (list.length === 1) return list[0]!;
  const verts = new Float32Array(list.reduce((s, m) => s + m.verts.length, 0));
  const tris = new Uint32Array(list.reduce((s, m) => s + m.tris.length, 0));
  let v = 0;
  let t = 0;
  for (const m of list) {
    verts.set(m.verts, v);
    for (let i = 0; i < m.tris.length; i++) tris[t + i] = m.tris[i]! + v / 3;
    v += m.verts.length;
    t += m.tris.length;
  }
  return { verts, tris };
}

/**
 * For each triangle, which of its edges (bits 1, 2, 4) the bit could touch. An
 * edge shared by two triangles is looked at once, and one at the bottom of a
 * valley (or between two faces that lie flat together) never: the faces beside
 * it are always touched first.
 */
function edgesToTest(m: Mesh): Uint8Array {
  const { verts: v, tris: t } = m;
  const n = t.length / 3;
  const flags = new Uint8Array(n).fill(7);
  let size = 1024;
  while (size < t.length * 2) size *= 2;
  const slots = new Int32Array(size).fill(-1);
  for (let e = 0; e < t.length; e++) {
    const f = (e / 3) | 0;
    const a = t[e]!;
    const b = t[f * 3 + ((e + 1) % 3)]!;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    let k = (Math.imul(lo, 73856093) ^ Math.imul(hi, 19349663)) & (size - 1);
    for (; ; k = (k + 1) & (size - 1)) {
      const o = slots[k]!;
      if (o < 0) {
        slots[k] = e;
        break;
      }
      const g = (o / 3) | 0;
      const c = t[o]!;
      const d = t[g * 3 + ((o + 1) % 3)]!;
      if (Math.min(c, d) !== lo || Math.max(c, d) !== hi) continue;
      flags[f]! &= ~(1 << e % 3);
      if (isValley(v, a, b, t[f * 3 + ((e + 2) % 3)]!, t[g * 3 + ((o + 2) % 3)]!)) flags[g]! &= ~(1 << o % 3);
      break;
    }
  }
  return flags;
}

/** Edge a-b with a face on each side (third points p and q): do they form a valley or lie flat, seen from above? */
function isValley(v: Float32Array, a: number, b: number, p: number, q: number): boolean {
  const ax = v[a * 3]!;
  const ay = v[a * 3 + 1]!;
  const az = v[a * 3 + 2]!;
  const ux = v[b * 3]! - ax;
  const uy = v[b * 3 + 1]! - ay;
  const uz = v[b * 3 + 2]! - az;
  const L = Math.hypot(ux, uy);
  if (L < 1e-6) return false;
  // Each face's climb, going away from the edge.
  const climb = (i: number): [number, number] => {
    const px = v[i * 3]! - ax;
    const py = v[i * 3 + 1]! - ay;
    const off = (ux * py - uy * px) / L;
    const along = (ux * px + uy * py) / L;
    return [off, (v[i * 3 + 2]! - az - (uz / L) * along) / Math.abs(off)];
  };
  const [d1, s1] = climb(p);
  const [d2, s2] = climb(q);
  // Both on one side: an overhang or a sharp rim, which can be touched.
  if (Math.abs(d1) < 1e-6 || Math.abs(d2) < 1e-6 || d1 > 0 === d2 > 0) return false;
  return s1 + s2 >= 0;
}

/** Answers "how low can this bit go here" for one model and one bit. */
export class DropIndex {
  private readonly x0: number;
  private readonly y0: number;
  private readonly size: number;
  private readonly nx: number;
  private readonly ny: number;
  /** Triangles in each square: `list` from start[k] to start[k + 1]. */
  private readonly start: Uint32Array;
  private readonly list: Uint32Array;
  private readonly topOf: Float32Array;
  private readonly triTop: Float32Array;
  private readonly flags: Uint8Array;
  private readonly seen: Uint32Array;
  private query = 0;

  constructor(
    readonly mesh: Mesh,
    readonly cutter: Cutter,
  ) {
    const { verts: v, tris: t } = mesh;
    const n = t.length / 3;
    const b = meshBounds(mesh);
    const w = Math.max(b.maxX - b.minX, 1e-3);
    const h = Math.max(b.maxY - b.minY, 1e-3);
    // Squares holding a few triangles each, but not much finer or coarser than the bit.
    const fit = Math.sqrt((w * h) / Math.max(1, n)) * 2;
    this.size = Math.max(Math.min(Math.max(fit, cutter.r / 4), cutter.r), Math.sqrt((w * h) / 4e6));
    this.x0 = b.minX;
    this.y0 = b.minY;
    this.nx = Math.floor(w / this.size) + 1;
    this.ny = Math.floor(h / this.size) + 1;
    this.flags = edgesToTest(mesh);
    this.triTop = new Float32Array(n);
    const count = new Uint32Array(this.nx * this.ny + 1);
    const visit = (f: number, put: (k: number) => void) => {
      const [a, c, d] = [t[f * 3]! * 3, t[f * 3 + 1]! * 3, t[f * 3 + 2]! * 3];
      const [ax, ay, bx, by, cx, cy] = [v[a]!, v[a + 1]!, v[c]!, v[c + 1]!, v[d]!, v[d + 1]!];
      const s = this.size;
      const i0 = Math.floor((Math.min(ax, bx, cx) - this.x0) / s);
      const i1 = Math.min(this.nx - 1, Math.floor((Math.max(ax, bx, cx) - this.x0) / s));
      const j0 = Math.floor((Math.min(ay, by, cy) - this.y0) / s);
      const j1 = Math.min(this.ny - 1, Math.floor((Math.max(ay, by, cy) - this.y0) / s));
      const small = (i1 - i0) * (j1 - j0) < 4;
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (small || touches(ax, ay, bx, by, cx, cy, this.x0 + i * s, this.y0 + j * s, s)) put(j * this.nx + i);
    };
    for (let f = 0; f < n; f++) {
      this.triTop[f] = Math.max(v[t[f * 3]! * 3 + 2]!, v[t[f * 3 + 1]! * 3 + 2]!, v[t[f * 3 + 2]! * 3 + 2]!);
      visit(f, (k) => count[k + 1]!++);
    }
    for (let k = 0; k < this.nx * this.ny; k++) count[k + 1]! += count[k]!;
    this.start = count;
    this.list = new Uint32Array(count[this.nx * this.ny]!);
    this.topOf = new Float32Array(this.nx * this.ny).fill(-Infinity);
    const at = count.slice();
    for (let f = 0; f < n; f++)
      visit(f, (k) => {
        this.list[at[k]!++] = f;
        if (this.triTop[f]! > this.topOf[k]!) this.topOf[k] = this.triTop[f]!;
      });
    this.seen = new Uint32Array(n);
  }

  /** The lowest the tip can be with the bit centred at (x, y), but not under `floor`. */
  drop(x: number, y: number, floor = -Infinity): number {
    const { r } = this.cutter;
    const s = this.size;
    const i0 = Math.max(0, Math.floor((x - r - this.x0) / s));
    const i1 = Math.min(this.nx - 1, Math.floor((x + r - this.x0) / s));
    const j0 = Math.max(0, Math.floor((y - r - this.y0) / s));
    const j1 = Math.min(this.ny - 1, Math.floor((y + r - this.y0) / s));
    let best = floor;
    if (i0 > i1 || j0 > j1) return best;
    const q = ++this.query;
    // The square under the centre first: it usually settles most of the others.
    const ci = Math.min(i1, Math.max(i0, Math.floor((x - this.x0) / s)));
    const cj = Math.min(j1, Math.max(j0, Math.floor((y - this.y0) / s)));
    best = this.square(cj * this.nx + ci, x, y, best, q);
    for (let j = j0; j <= j1; j++) {
      const gy = Math.max(0, this.y0 + j * s - y, y - this.y0 - (j + 1) * s);
      for (let i = i0; i <= i1; i++) {
        const k = j * this.nx + i;
        if (this.topOf[k]! <= best) continue;
        const gx = Math.max(0, this.x0 + i * s - x, x - this.x0 - (i + 1) * s);
        const d2 = gx * gx + gy * gy;
        if (d2 > r * r || this.topOf[k]! - this.cutter.rise(Math.sqrt(d2)) <= best) continue;
        best = this.square(k, x, y, best, q);
      }
    }
    return best;
  }

  private square(k: number, x: number, y: number, best: number, q: number): number {
    const { list, seen, triTop } = this;
    const end = this.start[k + 1]!;
    for (let p = this.start[k]!; p < end; p++) {
      const f = list[p]!;
      if (seen[f] === q) continue;
      seen[f] = q;
      if (triTop[f]! > best) best = this.triangle(f, x, y, best);
    }
    return best;
  }

  private triangle(f: number, x: number, y: number, best: number): number {
    const { verts: v, tris: t } = this.mesh;
    const c = this.cutter;
    const a = t[f * 3]! * 3;
    const b = t[f * 3 + 1]! * 3;
    const d = t[f * 3 + 2]! * 3;
    const ax = v[a]! - x;
    const ay = v[a + 1]! - y;
    const az = v[a + 2]!;
    const bx = v[b]! - x;
    const by = v[b + 1]! - y;
    const bz = v[b + 2]!;
    const cx = v[d]! - x;
    const cy = v[d + 1]! - y;
    const cz = v[d + 2]!;
    // The face: it is touched straight uphill from the bit's centre.
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) > 1e-9) {
      const gx = ((bz - az) * (cy - ay) - (cz - az) * (by - ay)) / area;
      const gy = ((cz - az) * (bx - ax) - (bz - az) * (cx - ax)) / area;
      const s = Math.sqrt(gx * gx + gy * gy);
      const reach = s > 1e-12 ? c.faceContact(s) : 0;
      const px = s > 1e-12 ? (reach * gx) / s : 0;
      const py = s > 1e-12 ? (reach * gy) / s : 0;
      const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
      const w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
      if (w0 >= -1e-6 && w1 >= -1e-6 && w0 + w1 <= 1 + 1e-6) {
        const z = az + gx * (px - ax) + gy * (py - ay) - c.rise(reach);
        if (z > best) best = z;
      }
    }
    const e = this.flags[f]!;
    if (e & 1) best = this.edge(ax, ay, az, bx, by, bz, best);
    if (e & 2) best = this.edge(bx, by, bz, cx, cy, cz, best);
    if (e & 4) best = this.edge(cx, cy, cz, ax, ay, az, best);
    return best;
  }

  /** An edge, relative to the bit's centre. Its ends are the model's corners. */
  private edge(ax: number, ay: number, az: number, bx: number, by: number, bz: number, best: number): number {
    if (az <= best && bz <= best) return best;
    const c = this.cutter;
    const r = c.r;
    const dx = bx - ax;
    const dy = by - ay;
    const L = Math.sqrt(dx * dx + dy * dy);
    if (L < 1e-7) {
      // Upright: only its top counts.
      const d = Math.sqrt(ax * ax + ay * ay);
      return d <= r ? Math.max(best, Math.max(az, bz) - c.rise(d)) : best;
    }
    const off = Math.abs(ax * dy - ay * dx) / L;
    if (off > r) return best;
    // Positions along the edge, from the spot nearest the centre.
    const ua = (ax * dx + ay * dy) / L;
    const ub = ua + L;
    const rim = Math.sqrt(r * r - off * off);
    const lo = Math.max(ua, -rim);
    const hi = Math.min(ub, rim);
    if (lo > hi) return best;
    const m = (bz - az) / L;
    let u = m >= 0 ? c.edgeContact(off, m) : -c.edgeContact(off, -m);
    u = Math.min(hi, Math.max(lo, u));
    const z = az + m * (u - ua) - c.rise(Math.min(r, Math.sqrt(off * off + u * u)));
    return z > best ? z : best;
  }
}

/** Does a triangle touch the square with corner (x, y) and side s? (A near miss may count.) */
export function touches(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, x: number, y: number, s: number): boolean {
  const mx = x + s / 2;
  const my = y + s / 2;
  const h = s / 2 + 1e-6;
  const turn = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) >= 0 ? 1 : -1;
  const out = (px: number, py: number, qx: number, qy: number) => {
    // Outside when the whole square is beyond this side.
    const nx = -(qy - py) * turn;
    const ny = (qx - px) * turn;
    return (mx - px) * nx + (my - py) * ny + h * (Math.abs(nx) + Math.abs(ny)) < 0;
  };
  return !out(ax, ay, bx, by) && !out(bx, by, cx, cy) && !out(cx, cy, ax, ay);
}
