// 2D view camera: where the view is looking and how far it is zoomed.
// This is view state, not model state: it is never saved in the job file.
// World units are mm, X to the right and Y up (like the machine).

import { MM_PER_INCH, type Units } from '../core/units';

export interface Camera2D {
  /** World point (mm) at the centre of the view. */
  readonly cx: number;
  readonly cy: number;
  /** Screen pixels per mm. */
  readonly scale: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export const MIN_SCALE = 0.02; // about 1 px per 2"
export const MAX_SCALE = 400; // about 1 px per 0.0001"

export function worldToScreen(cam: Camera2D, size: Size, x: number, y: number): [number, number] {
  return [size.width / 2 + (x - cam.cx) * cam.scale, size.height / 2 - (y - cam.cy) * cam.scale];
}

export function screenToWorld(cam: Camera2D, size: Size, sx: number, sy: number): [number, number] {
  return [cam.cx + (sx - size.width / 2) / cam.scale, cam.cy - (sy - size.height / 2) / cam.scale];
}

/** Move the view by a mouse drag of (dx, dy) screen pixels. */
export function pan(cam: Camera2D, dx: number, dy: number): Camera2D {
  return { ...cam, cx: cam.cx - dx / cam.scale, cy: cam.cy + dy / cam.scale };
}

/** Zoom by `factor`, keeping the world point under the cursor still. */
export function zoomAt(cam: Camera2D, size: Size, sx: number, sy: number, factor: number): Camera2D {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, cam.scale * factor));
  const [wx, wy] = screenToWorld(cam, size, sx, sy);
  return {
    scale,
    cx: wx - (sx - size.width / 2) / scale,
    cy: wy + (sy - size.height / 2) / scale,
  };
}

/** Fit a world box (mm) into the view with a margin. */
export function fitBox(size: Size, minX: number, minY: number, maxX: number, maxY: number, margin = 40): Camera2D {
  const w = Math.max(maxX - minX, 1e-6);
  const h = Math.max(maxY - minY, 1e-6);
  const sx = Math.max(size.width - 2 * margin, 1) / w;
  const sy = Math.max(size.height - 2 * margin, 1) / h;
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.min(sx, sy)));
  return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, scale };
}

/** Home view for an empty job: a 12" x 12" (300 mm) area with the origin in the middle. */
export function homeCamera(size: Size, units: Units): Camera2D {
  const half = (units === 'in' ? 12 * MM_PER_INCH : 300) / 2;
  return fitBox(size, -half, -half, half, half);
}

export interface GridSpacing {
  /** Minor line spacing in mm. */
  readonly minor: number;
  /** Major line spacing in mm (a whole number of minor steps). */
  readonly major: number;
}

const INCH_STEPS = [1 / 64, 1 / 32, 1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 6, 12, 24, 48, 96];
const INCH_MAJORS = [1 / 16, 1 / 4, 1, 12, 24, 48, 96, 192, 384];
const MM_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000];
const MM_MAJORS = [1, 5, 10, 50, 100, 500, 1000, 5000, 10000];

/**
 * Pick grid spacing in the user's units so minor lines are at least
 * `minPx` apart on screen. Inch grids use fractions and feet, mm grids 1-2-5.
 * Major lines are a whole number of minor steps, at least 4 apart.
 */
export function chooseGrid(scale: number, units: Units, minPx = 12): GridSpacing {
  const k = units === 'in' ? MM_PER_INCH : 1;
  const steps = (units === 'in' ? INCH_STEPS : MM_STEPS).map((s) => s * k);
  const majors = (units === 'in' ? INCH_MAJORS : MM_MAJORS).map((s) => s * k);
  const minor = steps.find((s) => s * scale >= minPx) ?? (steps[steps.length - 1] as number);
  const major =
    majors.find((m) => {
      const ratio = m / minor;
      return ratio >= 3.99 && Math.abs(ratio - Math.round(ratio)) < 1e-6;
    }) ?? minor * 10;
  return { minor, major };
}
