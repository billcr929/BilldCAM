// A 3D model seen from above, as a shaded picture: the 2D view and the import
// window draw it. Worked out for the model unturned and unmoved, so dragging
// or turning it needs no new picture.

import { heightsAbove } from '../cam/relief/heights';
import { meshOf, placeMesh } from '../cam/relief/place';
import type { Mesh } from '../cam/relief/drop';
import type { Relief } from '../core/model';
import { worldToScreen, type Camera2D, type Size } from './camera2d';
import { STOCK_COLOR } from './camOverlay';

/** Squares along the longer side. */
const PIXELS = 480;

type Placed = Omit<Relief, 'id' | 'name' | 'mesh' | 'triangles' | 'visible' | 'x' | 'y' | 'depth' | 'angle'>;

/** Shaded as if lit from the back left, with deeper parts a little darker. Clear where there is no model. */
export function shadeMesh(r: Placed, mesh: Mesh, pixels = PIXELS): HTMLCanvasElement {
  const [w, l, h] = r.size;
  const cell = Math.max(w, l) / pixels;
  const placed = placeMesh({ ...r, id: '', name: '', triangles: 0, visible: true, angle: 0, x: 0, y: 0, depth: 0 }, mesh, h);
  const g = heightsAbove(placed, { minX: -w / 2, minY: -l / 2, maxX: w / 2, maxY: l / 2 }, cell);
  const { nx, ny } = g;
  const canvas = document.createElement('canvas');
  canvas.width = nx;
  canvas.height = ny;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(nx, ny);
  const at = (i: number, j: number, or: number) => {
    const z = i < 0 || j < 0 || i >= nx || j >= ny ? -Infinity : g.h[j * nx + i]!;
    return z === -Infinity ? or : z;
  };
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const z = g.h[j * nx + i]!;
      if (z === -Infinity) continue;
      const dx = (at(i + 1, j, z) - at(i - 1, j, z)) / (2 * cell);
      const dy = (at(i, j + 1, z) - at(i, j - 1, z)) / (2 * cell);
      const light = Math.max(0, (dx * 0.5 - dy * 0.6 + 0.62) / (Math.hypot(dx, dy, 1) * 1));
      const k = (0.45 + 0.6 * Math.min(1, light)) * (0.82 + 0.18 * (z / h));
      // Rows run downward on screen.
      const p = ((ny - 1 - j) * nx + i) * 4;
      img.data[p] = Math.min(255, 236 * k + 12);
      img.data[p + 1] = Math.min(255, 218 * k + 12);
      img.data[p + 2] = Math.min(255, 186 * k + 12);
      img.data[p + 3] = 255;
    }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** The last picture of each mesh, and the size and side up it was made for. */
const pictures = new WeakMap<Relief['mesh'], { key: string; picture: HTMLCanvasElement | null }>();

function pictureOf(r: Relief): HTMLCanvasElement | null {
  // Only the proportions change how it looks.
  const key = [r.up, ...r.size.map((v) => (v / r.size[0]).toFixed(4))].join();
  const old = pictures.get(r.mesh);
  if (old?.key === key) return old.picture;
  const mesh = meshOf(r);
  const picture = mesh && shadeMesh(r, mesh);
  pictures.set(r.mesh, { key, picture });
  return picture;
}

/** Whether a point on the job is on the model's rectangle. */
export function onRelief(r: Relief, x: number, y: number): boolean {
  const a = (r.angle * Math.PI) / 180;
  const [dx, dy] = [x - r.x, y - r.y];
  return Math.abs(dx * Math.cos(a) + dy * Math.sin(a)) <= r.size[0] / 2 && Math.abs(dy * Math.cos(a) - dx * Math.sin(a)) <= r.size[1] / 2;
}

export function drawReliefs(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, reliefs: readonly Relief[], picked: string | null) {
  for (const r of reliefs) {
    if (!r.visible) continue;
    const [x, y] = worldToScreen(cam, size, r.x, r.y);
    const [w, l] = [r.size[0] * cam.scale, r.size[1] * cam.scale];
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate((-r.angle * Math.PI) / 180);
    const picture = pictureOf(r);
    if (picture) ctx.drawImage(picture, -w / 2, -l / 2, w, l);
    ctx.strokeStyle = r.id === picked ? '#177274' : STOCK_COLOR;
    ctx.lineWidth = r.id === picked ? 2 : 1;
    ctx.strokeRect(-w / 2, -l / 2, w, l);
    ctx.restore();
  }
}
