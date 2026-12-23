// Made-up 3D models for the tests, and STL files written from them.

import type { Mesh } from './drop';

/** A closed solid under z = f(x, y) on a w × h rectangle centred at 0, 0, with its flat bottom at z = 0. */
export function reliefMesh(w: number, h: number, nx: number, ny: number, f: (x: number, y: number) => number): Mesh {
  const verts: number[] = [];
  const tris: number[] = [];
  const at = (i: number, j: number) => j * (nx + 1) + i;
  for (let j = 0; j <= ny; j++)
    for (let i = 0; i <= nx; i++) {
      const x = (i / nx - 0.5) * w;
      const y = (j / ny - 0.5) * h;
      verts.push(x, y, f(x, y));
    }
  const N = (nx + 1) * (ny + 1);
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) verts.push((i / nx - 0.5) * w, (j / ny - 0.5) * h, 0);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const [a, b, c, d] = [at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)];
      tris.push(a, b, c, a, c, d);
      tris.push(N + a, N + c, N + b, N + a, N + d, N + c);
    }
  const wall = (a: number, b: number) => tris.push(a, N + a, N + b, a, N + b, b);
  for (let i = 0; i < nx; i++) {
    wall(at(i + 1, 0), at(i, 0));
    wall(at(i, ny), at(i + 1, ny));
  }
  for (let j = 0; j < ny; j++) {
    wall(at(0, j), at(0, j + 1));
    wall(at(nx, j + 1), at(nx, j));
  }
  return { verts: new Float32Array(verts), tris: new Uint32Array(tris) };
}

/** A dome of radius r and height z on a thin base. */
export const dome = (r: number, z: number, n = 48): Mesh => reliefMesh(2 * r, 2 * r, n, n, (x, y) => 1 + z * Math.sqrt(Math.max(0, 1 - (x * x + y * y) / (r * r))));

export function binaryStl(m: Mesh, header = 'made by a test'): ArrayBuffer {
  const n = m.tris.length / 3;
  const out = new DataView(new ArrayBuffer(84 + n * 50));
  [...header].slice(0, 80).forEach((ch, i) => out.setUint8(i, ch.charCodeAt(0)));
  out.setUint32(80, n, true);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) for (let a = 0; a < 3; a++) out.setFloat32(84 + i * 50 + 12 + k * 12 + a * 4, m.verts[m.tris[i * 3 + k]! * 3 + a]!, true);
  return out.buffer;
}

export function textStl(m: Mesh): ArrayBuffer {
  const lines = ['solid test'];
  for (let i = 0; i < m.tris.length; i += 3) {
    lines.push('  facet normal 0 0 0', '    outer loop');
    for (let k = 0; k < 3; k++) lines.push(`      vertex ${[0, 1, 2].map((a) => m.verts[m.tris[i + k]! * 3 + a]!.toExponential(6)).join(' ')}`);
    lines.push('    endloop', '  endfacet');
  }
  lines.push('endsolid test', '');
  return new TextEncoder().encode(lines.join('\n')).buffer as ArrayBuffer;
}
