// What the CAM panel draws over the 2D sketch: the stock outline, the machine's
// X/Y zero, and the toolpaths seen from above. View code only: it reads what
// the app worked out from the model and draws it.

import type { Vec } from '../core/geometry';
import type { SnapTarget } from '../core/sketchQuery';
import type { Move } from '../cam/moves';
import { worldToScreen, type Camera2D, type Size } from './camera2d';
import { theme } from '../ui/theme';

export interface CamOverlay {
  readonly stock: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number } | null;
  readonly zero: Vec | null;
  /** Toolpaths to draw; `on` ones are drawn stronger (the row picked in the panel). */
  readonly paths: readonly { readonly moves: readonly Move[]; readonly on: boolean }[];
  /** Curves of the shape the stock is sized from, drawn as picked. */
  readonly shapeIds?: readonly string[];
  /** Nested jobs: the sheets that aren't on the machine now, with their numbers. */
  readonly sheets?: readonly SheetBox[];
  /** A layout being tried, drawn over a faded sketch. */
  readonly nest?: { readonly sheets: readonly SheetBox[]; readonly lines: readonly (readonly Vec[])[] };
}

export interface SheetBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  /** Shown at the sheet's back left corner. */
  readonly name: string;
}

/** Picking for the CAM panel: a point (snapping to the sketch and extra spots), or a rectangle dragged out. */
export type CamPick =
  | { readonly kind: 'point'; readonly snaps: readonly SnapTarget[]; onPoint(t: SnapTarget): void }
  /** Click a closed shape, on its outline or inside it. `tol` is a few pixels in mm. */
  | { readonly kind: 'shape'; onShape(p: Vec, tol: number): void }
  | { readonly kind: 'rect'; onRect(a: Vec, b: Vec): void };

export const STOCK_COLOR = '#B07A3B';
export const PATH_COLOR = '#177274';

/** Corners, edge middles and centre of a box, for X/Y zero snapping. */
export function boxSnaps(b: { minX: number; minY: number; maxX: number; maxY: number }): SnapTarget[] {
  const out: SnapTarget[] = [];
  for (const fx of [0, 0.5, 1])
    for (const fy of [0, 0.5, 1]) {
      const p: Vec = [b.minX + fx * (b.maxX - b.minX), b.minY + fy * (b.maxY - b.minY)];
      out.push({ kind: fx === 0.5 && fy === 0.5 ? 'center' : fx === 0.5 || fy === 0.5 ? 'mid' : 'end', p });
    }
  return out;
}

function drawSheet(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, s: SheetBox, on: boolean) {
  const [x0, y1] = worldToScreen(cam, size, s.minX, s.minY);
  const [x1, y0] = worldToScreen(cam, size, s.maxX, s.maxY);
  ctx.save();
  ctx.globalAlpha = on ? 1 : 0.55;
  ctx.strokeStyle = STOCK_COLOR;
  ctx.lineWidth = on ? 1.5 : 1;
  ctx.setLineDash([8, 4]);
  if (on) {
    ctx.fillStyle = 'rgba(176,122,59,0.06)';
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
  }
  ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
  ctx.fillStyle = STOCK_COLOR;
  ctx.font = `600 11px ${theme.font}`;
  ctx.fillText(s.name, x0, y0 - 6);
  ctx.restore();
}

export function drawCamOverlay(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, o: CamOverlay) {
  ctx.save();
  if (o.nest) {
    // Fade the sketch, so the layout reads as the thing on screen.
    ctx.fillStyle = 'rgba(251,251,252,0.82)';
    ctx.fillRect(0, 0, size.width, size.height);
    for (const s of o.nest.sheets) drawSheet(ctx, cam, size, s, true);
    ctx.strokeStyle = PATH_COLOR;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (const line of o.nest.lines)
      line.forEach((p, i) => {
        const [x, y] = worldToScreen(cam, size, p[0], p[1]);
        if (i) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      });
    ctx.stroke();
  }
  for (const s of o.sheets ?? []) drawSheet(ctx, cam, size, s, false);
  if (o.stock) {
    const [ax, ay] = worldToScreen(cam, size, o.stock.minX, o.stock.minY);
    const [bx, by] = worldToScreen(cam, size, o.stock.maxX, o.stock.maxY);
    ctx.fillStyle = 'rgba(176,122,59,0.06)';
    ctx.fillRect(Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay));
    ctx.strokeStyle = STOCK_COLOR;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([8, 4]);
    ctx.strokeRect(Math.min(ax, bx), Math.min(ay, by), Math.abs(bx - ax), Math.abs(by - ay));
    ctx.setLineDash([]);
  }
  for (const pass of [false, true]) {
    for (const p of o.paths) {
      if (p.on !== pass) continue;
      ctx.strokeStyle = PATH_COLOR;
      ctx.globalAlpha = p.on ? 1 : 0.55;
      ctx.lineWidth = p.on ? 1.6 : 1;
      ctx.beginPath();
      let pen = false;
      for (const m of p.moves) {
        const [sx, sy] = worldToScreen(cam, size, m.x, m.y);
        if (m.kind === 'rapid') {
          ctx.moveTo(sx, sy);
          pen = true;
        } else if (pen) ctx.lineTo(sx, sy);
        else {
          ctx.moveTo(sx, sy);
          pen = true;
        }
      }
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  if (o.zero) {
    const [x, y] = worldToScreen(cam, size, o.zero[0], o.zero[1]);
    const L = 26;
    const arrow = (dx: number, dy: number, color: string, label: string) => {
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + dx * L, y + dy * L);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x + dx * (L + 6), y + dy * (L + 6));
      ctx.lineTo(x + dx * L - dy * 4, y + dy * L + dx * 4);
      ctx.lineTo(x + dx * L + dy * 4, y + dy * L - dx * 4);
      ctx.closePath();
      ctx.fill();
      ctx.font = `600 11px ${theme.font}`;
      ctx.fillText(label, x + dx * (L + 10) + (dy ? 5 : -3), y + dy * (L + 10) + (dx ? 4 : 0));
    };
    arrow(1, 0, theme.axisX, 'X');
    arrow(0, -1, theme.axisY, 'Y');
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = theme.text;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}
