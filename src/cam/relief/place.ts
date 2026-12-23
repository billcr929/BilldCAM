// Where a 3D model sits: turned to its side up, sized, rotated and moved.

import type { Relief } from '../../core/model';
import { lying, notFlat } from '../../core/reliefCommands';
import { unpackMesh } from './stl';
import type { Mesh } from './drop';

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
