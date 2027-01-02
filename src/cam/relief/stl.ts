// Reads STL files, including the broken ones people really have: cut-short
// downloads, binary files that claim to be text, bad numbers, cracks, holes,
// doubled faces, and scans with millions of triangles.
//
// STL has no units and no shared corners. This turns the loose triangles into
// a mesh with shared corners, mends what it can, and says what it did.

import { meshBounds, type Mesh } from './drop';

export interface StlResult {
  readonly mesh: Mesh;
  /** What was wrong with the file and what was done about it, for the import window. */
  readonly notes: readonly string[];
}

/** More triangles than this and the model is simplified; finer than a router can cut anyway. */
export const MAX_TRIANGLES = 800_000;

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** The file's triangles, nine numbers each, or why it can't be read. */
export function parseStl(data: ArrayBuffer): { soup: Float32Array; notes: string[] } | string {
  const bytes = new Uint8Array(data);
  const notes: string[] = [];
  let soup: Float32Array;
  const claimed = data.byteLength >= 84 ? new DataView(data).getUint32(80, true) : 0;
  const exact = data.byteLength >= 84 && data.byteLength === 84 + claimed * 50;
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2048));
  // "solid" at the start proves nothing: plenty of binary files say it too.
  if (!exact && /^\s*solid\b/i.test(head) && /\bfacet\b/i.test(head)) {
    soup = readText(bytes);
    if (!/endsolid/i.test(new TextDecoder('latin1').decode(bytes.subarray(Math.max(0, bytes.length - 400))))) notes.push('The file is cut short; some of the model may be missing');
  } else {
    if (data.byteLength < 84) return 'Not an STL file';
    const there = Math.floor((data.byteLength - 84) / 50);
    if (claimed === 0 || there === 0) return 'The STL file is empty';
    // A made-up count this far off means it isn't an STL at all.
    if (!exact && claimed > there * 50) return 'Not an STL file';
    if (claimed > there) notes.push(`The file is cut short: ${count(claimed - there, 'triangle')} missing`);
    const n = Math.min(claimed, there);
    const view = new DataView(data);
    soup = new Float32Array(n * 9);
    for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) soup[i * 9 + k] = view.getFloat32(84 + i * 50 + 12 + k * 4, true);
  }
  if (soup.length === 0) return 'The STL file is empty';
  return { soup, notes };
}

/** Text STL: every "vertex x y z", three to a triangle. Read in pieces, so size doesn't matter. */
function readText(bytes: Uint8Array): Float32Array {
  let out = new Float32Array(9 * 4096);
  let n = 0;
  const decoder = new TextDecoder('latin1');
  const CHUNK = 1 << 22;
  let rest = '';
  let corner = 0;
  for (let at = 0; at < bytes.length; at += CHUNK) {
    let text = rest + decoder.decode(bytes.subarray(at, at + CHUNK));
    if (at + CHUNK < bytes.length) {
      const cut = text.lastIndexOf('\n');
      rest = text.slice(cut + 1);
      text = text.slice(0, cut + 1);
    }
    for (const m of text.matchAll(/\b(facet|vertex)\b[ \t]*(\S*)[ \t]*(\S*)[ \t]*(\S*)/gi)) {
      if (m[1]!.toLowerCase() === 'facet') {
        // A face that never got its three corners is dropped.
        n -= corner * 3;
        corner = 0;
        continue;
      }
      if (n + 3 > out.length) {
        const more = new Float32Array(out.length * 2);
        more.set(out);
        out = more;
      }
      out[n++] = Number(m[2]);
      out[n++] = Number(m[3]);
      out[n++] = Number(m[4]);
      corner = (corner + 1) % 3;
    }
  }
  return out.slice(0, n - (n % 9));
}

/** Read and mend an STL file. */
export function readStl(data: ArrayBuffer, limit = MAX_TRIANGLES): StlResult | string {
  const raw = parseStl(data);
  if (typeof raw === 'string') return raw;
  const { notes } = raw;
  let { soup } = raw;
  // Numbers that aren't numbers, or are absurd, take their triangle with them.
  const keep: number[] = [];
  for (let i = 0; i < soup.length; i += 9) {
    let ok = true;
    for (let k = 0; k < 9; k++) if (!(Math.abs(soup[i + k]!) < 1e7)) ok = false;
    if (ok) keep.push(i);
  }
  if (keep.length * 9 < soup.length) {
    const bad = soup.length / 9 - keep.length;
    const good = new Float32Array(keep.length * 9);
    keep.forEach((i, j) => good.set(soup.subarray(i, i + 9), j * 9));
    soup = good;
    notes.push(`${count(bad, 'broken triangle')} dropped`);
  }
  let mesh = weld(soup);
  if (mesh.tris.length === 0) return 'The STL file has no usable triangles';
  const b = meshBounds(mesh);
  const flat = [b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ].filter((d) => d < 1e-6).length;
  if (flat >= 2) return 'The model has no size';
  const size = Math.max(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ);
  if (mesh.tris.length / 3 > limit) {
    const before = mesh.tris.length / 3;
    // Corners closer than a small fraction of the model's size become one, on average still on the surface.
    const fine = mesh;
    for (let steps = 4096; steps >= 300 && mesh.tris.length / 3 > limit; steps /= 1.4) mesh = cluster(fine, size / steps);
    if (mesh.tris.length / 3 > limit * 2) return `Too many triangles (${before.toLocaleString('en-US')})`;
    notes.push(`Simplified from ${before.toLocaleString('en-US')} to ${count(mesh.tris.length / 3, 'triangle')}`);
  }
  mesh = closeCracks(mesh, size * 1e-4);
  const filled = fillHoles(mesh);
  mesh = filled.mesh;
  if (filled.filled) notes.push(`${count(filled.filled, 'hole')} filled`);
  if (filled.left) notes.push(LEFT_OPEN);
  return { mesh: centred(mesh), notes };
}

/** Said of a sheet with no back, and of a model with a large part of its surface gone: the bit goes down where there is none. */
export const LEFT_OPEN = 'The model is open; check it in 3D';

/** Move the model's middle to 0, 0, 0, so its numbers stay small and exact. */
function centred(m: Mesh): Mesh {
  const b = meshBounds(m);
  const [x, y, z] = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, (b.minZ + b.maxZ) / 2];
  const verts = new Float32Array(m.verts.length);
  for (let i = 0; i < verts.length; i += 3) {
    verts[i] = m.verts[i]! - x;
    verts[i + 1] = m.verts[i + 1]! - y;
    verts[i + 2] = m.verts[i + 2]! - z;
  }
  return { verts, tris: m.tris };
}

/** Numbers equal corners alike. `key` gives a corner's three whole numbers. */
function numberCorners(n: number, key: (i: number, out: Int32Array) => void): { ids: Uint32Array; firsts: number[] } {
  let size = 1024;
  while (size < n * 2) size *= 2;
  const slots = new Int32Array(size).fill(-1);
  const keys: number[] = [];
  const ids = new Uint32Array(n);
  const firsts: number[] = [];
  const k = new Int32Array(3);
  for (let i = 0; i < n; i++) {
    key(i, k);
    let h = (Math.imul(k[0]!, 73856093) ^ Math.imul(k[1]!, 19349663) ^ Math.imul(k[2]!, 83492791)) >>> 0;
    h = (h ^ (h >>> 15)) & (size - 1);
    for (; ; h = (h + 1) & (size - 1)) {
      const s = slots[h]!;
      if (s < 0) {
        slots[h] = firsts.length;
        ids[i] = firsts.length;
        firsts.push(i);
        keys.push(k[0]!, k[1]!, k[2]!);
        break;
      }
      if (keys[s * 3] === k[0] && keys[s * 3 + 1] === k[1] && keys[s * 3 + 2] === k[2]) {
        ids[i] = s;
        break;
      }
    }
  }
  return { ids, firsts };
}

/** Shared corners from loose triangles; collapsed and doubled triangles go. */
function weld(soup: Float32Array): Mesh {
  let lo = [Infinity, Infinity, Infinity];
  let hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < soup.length; i++) {
    const a = i % 3;
    if (soup[i]! < lo[a]!) lo[a] = soup[i]!;
    if (soup[i]! > hi[a]!) hi[a] = soup[i]!;
  }
  const step = Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!, 1e-9) * 1e-6;
  const { ids, firsts } = numberCorners(soup.length / 3, (i, k) => {
    for (let a = 0; a < 3; a++) k[a] = Math.round((soup[i * 3 + a]! - lo[a]!) / step);
  });
  const verts = new Float32Array(firsts.length * 3);
  firsts.forEach((f, i) => {
    for (let a = 0; a < 3; a++) verts[i * 3 + a] = soup[f * 3 + a]!;
  });
  return { verts, tris: cleanTriangles(ids) };
}

/** Drop triangles with two corners alike, and second copies of the same three corners. */
function cleanTriangles(t: Uint32Array): Uint32Array {
  const live: number[] = [];
  for (let i = 0; i < t.length; i += 3) if (t[i] !== t[i + 1] && t[i + 1] !== t[i + 2] && t[i] !== t[i + 2]) live.push(i);
  const s = [0, 0, 0];
  const { firsts } = numberCorners(live.length, (j, k) => {
    const i = live[j]!;
    s[0] = t[i]!;
    s[1] = t[i + 1]!;
    s[2] = t[i + 2]!;
    s.sort((a, b) => a - b);
    k[0] = s[0]!;
    k[1] = s[1]!;
    k[2] = s[2]!;
  });
  const out = new Uint32Array(firsts.length * 3);
  firsts.forEach((j, n) => {
    const i = live[j]!;
    out[n * 3] = t[i]!;
    out[n * 3 + 1] = t[i + 1]!;
    out[n * 3 + 2] = t[i + 2]!;
  });
  return out;
}

/** Merge corners that share a small cube, into their average. */
function cluster(m: Mesh, cube: number): Mesh {
  const b = meshBounds(m);
  const { ids, firsts } = numberCorners(m.verts.length / 3, (i, k) => {
    k[0] = Math.floor((m.verts[i * 3]! - b.minX) / cube);
    k[1] = Math.floor((m.verts[i * 3 + 1]! - b.minY) / cube);
    k[2] = Math.floor((m.verts[i * 3 + 2]! - b.minZ) / cube);
  });
  const sum = new Float64Array(firsts.length * 3);
  const n = new Uint32Array(firsts.length);
  ids.forEach((id, i) => {
    n[id]!++;
    for (let a = 0; a < 3; a++) sum[id * 3 + a]! += m.verts[i * 3 + a]!;
  });
  const verts = new Float32Array(sum.length);
  for (let i = 0; i < sum.length; i++) verts[i] = sum[i]! / n[(i / 3) | 0]!;
  return { verts, tris: cleanTriangles(m.tris.map((v) => ids[v]!)) };
}

/** Edges that only one triangle uses, as [from, to] in the direction that triangle runs. */
export function openEdges(t: Uint32Array): [number, number][] {
  let size = 1024;
  while (size < t.length * 2) size *= 2;
  const slots = new Int32Array(size).fill(-1);
  const uses = new Uint8Array(t.length);
  const next = (e: number) => (e % 3 === 2 ? t[e - 2]! : t[e + 1]!);
  for (let e = 0; e < t.length; e++) {
    const lo = Math.min(t[e]!, next(e));
    const hi = Math.max(t[e]!, next(e));
    let k = (Math.imul(lo, 73856093) ^ Math.imul(hi, 19349663)) & (size - 1);
    for (; ; k = (k + 1) & (size - 1)) {
      const o = slots[k]!;
      if (o < 0) {
        slots[k] = e;
        uses[e] = 1;
        break;
      }
      if (Math.min(t[o]!, next(o)) === lo && Math.max(t[o]!, next(o)) === hi) {
        if (uses[o]! < 200) uses[o]!++;
        break;
      }
    }
  }
  const out: [number, number][] = [];
  for (let e = 0; e < t.length; e++) if (uses[e] === 1) out.push([t[e]!, next(e)]);
  return out;
}

/** Join corners along open edges that are almost, but not quite, in the same place. */
function closeCracks(m: Mesh, near: number): Mesh {
  const open = openEdges(m.tris);
  if (open.length === 0) return m;
  const rim = [...new Set(open.flat())];
  const cells = new Map<string, number[]>();
  const cell = (i: number) => [0, 1, 2].map((a) => Math.floor(m.verts[i * 3 + a]! / near));
  const to = new Map<number, number>();
  for (const i of rim) {
    const c = cell(i);
    let hit = -1;
    for (let a = -1; a <= 1 && hit < 0; a++)
      for (let b = -1; b <= 1 && hit < 0; b++)
        for (let d = -1; d <= 1 && hit < 0; d++)
          for (const j of cells.get(`${c[0]! + a},${c[1]! + b},${c[2]! + d}`) ?? [])
            if (Math.hypot(m.verts[i * 3]! - m.verts[j * 3]!, m.verts[i * 3 + 1]! - m.verts[j * 3 + 1]!, m.verts[i * 3 + 2]! - m.verts[j * 3 + 2]!) <= near) hit = j;
    if (hit >= 0) to.set(i, hit);
    else {
      const k = c.join();
      cells.set(k, [...(cells.get(k) ?? []), i]);
    }
  }
  return to.size === 0 ? m : { verts: m.verts, tris: cleanTriangles(m.tris.map((v) => to.get(v) ?? v)) };
}

const areaOf = (v: Float32Array, t: ArrayLike<number>): number => {
  let sum = 0;
  for (let i = 0; i < t.length; i += 3) {
    const [a, b, c] = [t[i]! * 3, t[i + 1]! * 3, t[i + 2]! * 3];
    const [px, py, pz] = [v[b]! - v[a]!, v[b + 1]! - v[a + 1]!, v[b + 2]! - v[a + 2]!];
    const [qx, qy, qz] = [v[c]! - v[a]!, v[c + 1]! - v[a + 1]!, v[c + 2]! - v[a + 2]!];
    sum += Math.hypot(py * qz - pz * qy, pz * qx - px * qz, px * qy - py * qx) / 2;
  }
  return sum;
};

/**
 * Close holes with new triangles. An opening nearly as long as the whole model
 * and with a good share of its surface isn't a hole: it is the edge of an open
 * sheet (a terrain, or a carving with no back), and closing it would bury the
 * model. A long thin one is a missing triangle or two.
 */
export function fillHoles(m: Mesh): { mesh: Mesh; filled: number; /** Openings that large, left as they are. */ left: number } {
  const open = openEdges(m.tris);
  if (open.length === 0) return { mesh: m, filled: 0, left: 0 };
  const b = meshBounds(m);
  const whole = Math.hypot(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ);
  const added: number[] = [];
  let filled = 0;
  let left = 0;
  let area = -1;
  for (const loop of rings(open)) {
    let [x0, y0, z0, x1, y1, z1] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const i of loop) {
      const [x, y, z] = [m.verts[i * 3]!, m.verts[i * 3 + 1]!, m.verts[i * 3 + 2]!];
      [x0, y0, z0, x1, y1, z1] = [Math.min(x0, x), Math.min(y0, y), Math.min(z0, z), Math.max(x1, x), Math.max(y1, y), Math.max(z1, z)];
    }
    if (Math.hypot(x1 - x0, y1 - y0, z1 - z0) > whole * 0.6) {
      if (area < 0) area = areaOf(m.verts, m.tris);
      if (areaOf(m.verts, patch(m.verts, loop)) > area * 0.1) {
        left++;
        continue;
      }
    }
    added.push(...patch(m.verts, loop));
    filled++;
  }
  if (!filled) return { mesh: m, filled, left };
  const tris = new Uint32Array(m.tris.length + added.length);
  tris.set(m.tris);
  tris.set(added, m.tris.length);
  return { mesh: { verts: m.verts, tris }, filled, left };
}

/** Closed rings of open edges. */
function rings(open: readonly [number, number][]): number[][] {
  const at = new Map<number, number[]>();
  open.forEach(([a, b], e) => {
    for (const v of [a, b]) at.set(v, [...(at.get(v) ?? []), e]);
  });
  const used = new Uint8Array(open.length);
  const out: number[][] = [];
  for (let e = 0; e < open.length; e++) {
    if (used[e]) continue;
    used[e] = 1;
    const path = [open[e]![0], open[e]![1]];
    for (;;) {
      const v = path[path.length - 1]!;
      const n = at.get(v)!.find((k) => !used[k]);
      if (n === undefined) break;
      used[n] = 1;
      const w = open[n]![0] === v ? open[n]![1] : open[n]![0];
      const back = path.indexOf(w);
      path.push(w);
      // Came round: take the ring off, and carry on with what led up to it.
      if (back >= 0) {
        const ring = path.splice(back + 1);
        if (ring.length >= 3) out.push(ring);
        if (back === 0) break;
      }
    }
  }
  return out;
}

/** Triangles across a ring, by cutting off corners; seen square-on to the ring. */
function patch(v: Float32Array, ring: number[]): number[] {
  const p = (i: number) => [v[i * 3]!, v[i * 3 + 1]!, v[i * 3 + 2]!] as const;
  // The direction the ring faces (Newell).
  const n = [0, 0, 0];
  ring.forEach((i, k) => {
    const [ax, ay, az] = p(i);
    const [bx, by, bz] = p(ring[(k + 1) % ring.length]!);
    n[0]! += (ay - by) * (az + bz);
    n[1]! += (az - bz) * (ax + bx);
    n[2]! += (ax - bx) * (ay + by);
  });
  const drop = n.map(Math.abs).indexOf(Math.max(...n.map(Math.abs)));
  const [ia, ib] = [[1, 2], [2, 0], [0, 1]][drop]! as [number, number];
  const sign = n[drop]! >= 0 ? 1 : -1;
  const pts = ring.map((i) => [p(i)[ia]!, p(i)[ib]! * sign] as const);
  const turn = (a: number, b: number, c: number) => (pts[b]![0] - pts[a]![0]) * (pts[c]![1] - pts[a]![1]) - (pts[b]![1] - pts[a]![1]) * (pts[c]![0] - pts[a]![0]);
  const left = ring.map((_, i) => i);
  const out: number[] = [];
  while (left.length > 3) {
    let cut = -1;
    for (let k = 0; k < left.length && cut < 0; k++) {
      const [a, b, c] = [left[(k + left.length - 1) % left.length]!, left[k]!, left[(k + 1) % left.length]!];
      if (turn(a, b, c) <= 0) continue;
      if (!left.some((q) => q !== a && q !== b && q !== c && turn(a, b, q) > 0 && turn(b, c, q) > 0 && turn(c, a, q) > 0)) cut = k;
    }
    // Tangled ring: any corner will do.
    if (cut < 0) cut = 0;
    const [a, b, c] = [left[(cut + left.length - 1) % left.length]!, left[cut]!, left[(cut + 1) % left.length]!];
    out.push(ring[a]!, ring[b]!, ring[c]!);
    left.splice(cut, 1);
  }
  out.push(...left.map((i) => ring[i]!));
  return out;
}

const toText = (a: Uint8Array): string => {
  const parts: string[] = [];
  // Whole groups of three bytes, so the pieces join up.
  for (let i = 0; i < a.length; i += 0x6000) parts.push(btoa(String.fromCharCode(...a.subarray(i, i + 0x6000))));
  return parts.join('');
};
const fromText = (t: string): ArrayBuffer => {
  const s = atob(t);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out.buffer;
};

/** A mesh as text, for the job file. */
export function packMesh(m: Mesh): { verts: string; tris: string } {
  const bytes = (a: Float32Array | Uint32Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  return { verts: toText(bytes(m.verts)), tris: toText(bytes(m.tris)) };
}

/** Back to a mesh, or null when the text is damaged. */
export function unpackMesh(p: { readonly verts: string; readonly tris: string }): Mesh | null {
  try {
    const verts = new Float32Array(fromText(p.verts));
    const tris = new Uint32Array(fromText(p.tris));
    if (verts.length === 0 || verts.length % 3 || tris.length === 0 || tris.length % 3) return null;
    const n = verts.length / 3;
    for (const i of tris) if (i >= n) return null;
    for (const x of verts) if (!Number.isFinite(x)) return null;
    return { verts, tris };
  } catch {
    return null;
  }
}
