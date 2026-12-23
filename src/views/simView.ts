// The simulation in the 3D view: the wood as it is cut, and the bit cutting it.
// It follows a Playback and redraws only the part of the wood that changed.

import * as THREE from 'three';
import type { CellBox, Playback } from '../cam/playback';
import { vSlope, type SimBit } from '../cam/bitCut';
import type { SimGrid } from '../cam/sim';

const WOOD = 0xe3cfa8;
const CUTTER = 0x9aa4af;
const SHANK = 0x6b747e;

/** The simulated stock: its cut top surface and its four sides. The first nx × ny points are the grid's cells. */
export function simMesh(g: SimGrid): THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> {
  const { nx, ny } = g;
  const n = nx * ny;
  const pos = new Float32Array((n + 2 * (nx + ny)) * 3);
  const idx = new Uint32Array(((nx - 1) * (ny - 1) + 2 * (nx - 1 + ny - 1)) * 6);
  let v = 0;
  let e = 0;
  const put = (x: number, y: number, z: number) => {
    pos.set([x, y, z], v * 3);
    return v++;
  };
  const quad = (a: number, b: number, c: number, d: number) => {
    idx.set([a, b, c, a, c, d], e);
    e += 6;
  };
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) put(g.x0 + i * g.cell, g.y0 + j * g.cell, g.h[j * nx + i]!);
  for (let j = 0; j < ny - 1; j++)
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i;
      quad(a, a + 1, a + nx + 1, a + nx);
    }
  // Sides: each edge row of the top joined down to the bottom.
  const side = (count: number, first: number, step: number, outward: boolean) => {
    const low = v;
    for (let t = 0; t < count; t++) {
      const k = first + t * step;
      put(pos[k * 3]!, pos[k * 3 + 1]!, g.bottom);
    }
    for (let t = 0; t < count - 1; t++) {
      const [a, b, c, d] = [first + t * step, first + (t + 1) * step, low + t + 1, low + t];
      if (outward) quad(a, d, c, b);
      else quad(a, b, c, d);
    }
  };
  side(nx, 0, 1, false);
  side(nx, (ny - 1) * nx, 1, true);
  side(ny, 0, nx, true);
  side(ny, nx - 1, nx, false);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  // Flat shading needs no normals, so cutting only has to move points.
  const mat = new THREE.MeshStandardMaterial({ color: WOOD, roughness: 0.85, metalness: 0, flatShading: true, side: THREE.DoubleSide });
  // Where the bit went through, nothing is left to draw.
  mat.clippingPlanes = [new THREE.Plane(new THREE.Vector3(0, 0, 1), -(g.bottom + 0.01))];
  // Deeper wood is darker, or a pocket's floor would look the same as the top.
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.woodTop = { value: g.top };
    shader.uniforms.woodDepth = { value: g.top - g.bottom };
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying float woodZ;').replace('#include <begin_vertex>', '#include <begin_vertex>\nwoodZ = position.z;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float woodZ;\nuniform float woodTop;\nuniform float woodDepth;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= 1.0 - 0.45 * clamp((woodTop - woodZ) / woodDepth, 0.0, 1.0);');
  };
  const mesh = new THREE.Mesh(geo, mat);
  // Its points move under three.js's feet, so don't let it judge what is in view.
  mesh.frustumCulled = false;
  return mesh;
}

/** A simulated two-sided part: its cut top and bottom, joined round the edge, open where a cut goes through. */
function twoSidedMesh(g: SimGrid, under: Float32Array): THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> {
  const { nx, ny } = g;
  const n = nx * ny;
  const pos = new Float32Array(n * 6);
  const gone = new Uint8Array(n);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      let hi = g.h[k]!;
      let lo = under[k]!;
      if (hi - lo < 0.01) {
        // Nothing left: the two sheets meet here, which closes the walls of the hole.
        gone[k] = 1;
        hi = lo = Math.min(g.top, Math.max(g.bottom, (hi + lo) / 2));
      }
      pos.set([g.x0 + i * g.cell, g.y0 + j * g.cell, hi], k * 3);
      pos.set([g.x0 + i * g.cell, g.y0 + j * g.cell, lo], (n + k) * 3);
    }
  const idx: number[] = [];
  for (let j = 0; j < ny - 1; j++)
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i;
      if (gone[a] && gone[a + 1] && gone[a + nx] && gone[a + nx + 1]) continue;
      idx.push(a, a + 1, a + nx + 1, a, a + nx + 1, a + nx);
      idx.push(n + a, n + a + nx + 1, n + a + 1, n + a, n + a + nx, n + a + nx + 1);
    }
  const wall = (a: number, b: number) => idx.push(a, n + a, n + b, a, n + b, b);
  for (let i = 0; i < nx - 1; i++) {
    wall(i, i + 1);
    wall((ny - 1) * nx + i, (ny - 1) * nx + i + 1);
  }
  for (let j = 0; j < ny - 1; j++) {
    wall(j * nx, (j + 1) * nx);
    wall(j * nx + nx - 1, (j + 1) * nx + nx - 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: WOOD, roughness: 0.85, side: THREE.DoubleSide }));
}

/** The cut stock, one or both faces. */
export const cutMesh = (g: SimGrid) => (g.under ? twoSidedMesh(g, g.under) : simMesh(g));

/** Outline of a bit from its tip up: [radius, height] pairs, mm. */
export function bitProfile(bit: SimBit, reach: number): { cutter: [number, number][]; shank: [number, number][] } {
  const r = bit.diameter / 2;
  const tip: [number, number][] = [[0, 0]];
  if (bit.type === 'flat') tip.push([r, 0]);
  else if (bit.type === 'vbit') tip.push([r, r * vSlope(bit.angle!)]);
  else for (let i = 1; i <= 12; i++) tip.push([r * Math.sin((i * Math.PI) / 24), r - r * Math.cos((i * Math.PI) / 24)]);
  const top = Math.max(reach, r * 4, tip[tip.length - 1]![1] + r);
  const rs = Math.max(r, 3.175);
  return {
    cutter: [...tip, [r, top], [0, top]],
    shank: [[0, top], [rs, top], [rs, top + 25], [0, top + 25]],
  };
}

function bitMesh(bit: SimBit, reach: number): THREE.Group {
  const group = new THREE.Group();
  const { cutter, shank } = bitProfile(bit, reach);
  const lathe = (pts: [number, number][], color: number) => {
    const geo = new THREE.LatheGeometry(pts.map(([r, z]) => new THREE.Vector2(r, z)), 40);
    geo.rotateX(Math.PI / 2);
    group.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, roughness: 0.35, metalness: 0.2, flatShading: true, side: THREE.DoubleSide })));
  };
  lathe(cutter, CUTTER);
  lathe(shank, SHANK);
  return group;
}

function dispose(o: THREE.Object3D) {
  o.traverse((c) => {
    if (!(c instanceof THREE.Mesh)) return;
    (c.geometry as THREE.BufferGeometry).dispose();
    (c.material as THREE.Material).dispose();
  });
}

export class SimView {
  readonly group = new THREE.Group();
  private readonly wood: ReturnType<typeof simMesh>;
  private bit = new THREE.Group();
  private shown = -1;

  constructor(private readonly play: Playback) {
    this.wood = simMesh(play.grid);
    this.group.add(this.wood, this.bit);
    this.moveBit();
  }

  /** Bring the picture up to date after a seek. */
  update(cut: CellBox | null) {
    if (cut) {
      const g = this.play.grid;
      const attr = this.wood.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let j = cut.j0; j <= cut.j1; j++) for (let i = cut.i0; i <= cut.i1; i++) attr.array[(j * g.nx + i) * 3 + 2] = g.h[j * g.nx + i]!;
      const from = (cut.j0 * g.nx + cut.i0) * 3;
      attr.addUpdateRange(from, (cut.j1 * g.nx + cut.i1 + 1) * 3 - from);
      attr.needsUpdate = true;
    }
    this.moveBit();
  }

  private moveBit() {
    const now = this.play.now();
    if (now.bit !== this.shown) {
      this.shown = now.bit;
      this.group.remove(this.bit);
      dispose(this.bit);
      const { top, bottom } = this.play.grid;
      this.bit = bitMesh(this.play.bits[now.bit]!, top - bottom + 6);
      this.group.add(this.bit);
    }
    this.bit.position.set(...now.tip);
  }

  dispose() {
    dispose(this.group);
  }
}
