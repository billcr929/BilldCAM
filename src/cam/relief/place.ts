// Where a 3D model sits: turned to its side up, sized, rotated and moved.

import type { Relief } from '../../core/model';
import { lying, notFlat, type ReliefSpec } from '../../core/reliefCommands';
import { MM_PER_INCH, type Units } from '../../core/units';
import { packMesh, unpackMesh } from './stl';
import { meshBounds, type Mesh } from './drop';

/** A model as read from a file in these units, ready to be put in the job at its own size. */
export function importedRelief(name: string, mesh: Mesh, units: Units, up: Relief['up']): Omit<ReliefSpec, 'x' | 'y'> {
  const k = units === 'in' ? MM_PER_INCH : 1;
  const b0 = meshBounds(mesh);
  const mid = [(b0.minX + b0.maxX) / 2, (b0.minY + b0.maxY) / 2, (b0.minZ + b0.maxZ) / 2];
  // Kept centred on 0, 0, 0, which is what placing it counts on.
  const m = { verts: mesh.verts.map((v, i) => (v - mid[i % 3]!) * k), tris: mesh.tris };
  const b = meshBounds(m);
  const natural = [b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ] as const;
  const size = lying(natural, up).map(notFlat) as [number, number, number];
  return { name, mesh: packMesh(m), triangles: m.tris.length / 3, natural, up, size, angle: 0, depth: 0, visible: true };
}

/** The model's triangles in the job, with its highest point at `top`. */
export function placeMesh(r: Omit<Relief, 'mesh'>, m: Mesh, top: number): Mesh {
  const [w, l, h] = lying(r.natural, r.up);
  const kx = r.size[0] / notFlat(w);
  const ky = r.size[1] / notFlat(l);
  const kz = r.size[2] / notFlat(h);
  const a = (r.angle * Math.PI) / 180;
  const [cos, sin] = [Math.cos(a), Math.sin(a)];
  const src = m.verts;
  const verts = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    const [x, y, z] = [src[i]!, src[i + 1]!, src[i + 2]!];
    let p: number;
    let q: number;
    let s: number;
    switch (r.up) {
      case 'z': [p, q, s] = [x, y, z]; break;
      case '-z': [p, q, s] = [x, -y, -z]; break;
      case 'x': [p, q, s] = [-z, y, x]; break;
      case '-x': [p, q, s] = [z, y, -x]; break;
      case 'y': [p, q, s] = [x, -z, y]; break;
      case '-y': [p, q, s] = [x, z, -y]; break;
    }
    p *= kx;
    q *= ky;
    verts[i] = r.x + p * cos - q * sin;
    verts[i + 1] = r.y + p * sin + q * cos;
    verts[i + 2] = top - r.size[2] / 2 + s * kz;
  }
  return { verts, tris: m.tris };
}

/** The model's outline box from above, once turned. */
export function reliefBox(r: Pick<Relief, 'size' | 'angle' | 'x' | 'y'>): { minX: number; minY: number; maxX: number; maxY: number } {
  const a = (r.angle * Math.PI) / 180;
  const w = (Math.abs(r.size[0] * Math.cos(a)) + Math.abs(r.size[1] * Math.sin(a))) / 2;
  const h = (Math.abs(r.size[0] * Math.sin(a)) + Math.abs(r.size[1] * Math.cos(a))) / 2;
  return { minX: r.x - w, minY: r.y - h, maxX: r.x + w, maxY: r.y + h };
}

/** Meshes unpacked from the job, kept while the job holds them. */
const unpacked = new WeakMap<Relief['mesh'], Mesh | { damaged: true }>();

/** The model's triangles, or null when they are damaged. */
export function meshOf(r: Pick<Relief, 'mesh'>): Mesh | null {
  let m = unpacked.get(r.mesh);
  if (!m) unpacked.set(r.mesh, (m = unpackMesh(r.mesh) ?? { damaged: true }));
  return 'damaged' in m ? null : m;
}
