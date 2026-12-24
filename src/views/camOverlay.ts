// What the CAM panel draws over the 2D sketch: the stock outline, the machine's
// X/Y zero, and the toolpaths seen from above. View code only: it reads what
// the app worked out from the model and draws it.

import type { Vec } from '../core/geometry';
import type { SnapTarget } from '../core/sketchQuery';
import type { Stock, Side } from '../core/model';
import type { Move } from '../cam/moves';
import type { StockBox } from '../cam/stock';
import { zeroOnBoard } from '../cam/turn';
import { worldToScreen, type Camera2D, type Size } from './camera2d';
import { theme } from '../ui/theme';

/** Zero on a board being set up, as the 3D view shows it. */
export interface SetupMarks {
  /** Where it is, and which way each axis runs (-1 when the board lies turned over). */
  readonly zero: { readonly at: Vec3; readonly dirs: Vec3 } | null;
  /** The corners, edge middles and centre it can be set on. */
  readonly spots: readonly { readonly fx: 0 | 0.5 | 1; readonly fy: 0 | 0.5 | 1; readonly at: Vec3; readonly on: boolean }[];
}
type Vec3 = readonly [number, number, number];

export interface CamOverlay {
  readonly stock: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number } | null;
  readonly zero: Vec | null;
  /** The axis that points the other way because the bottom is up on the machine. */
  readonly mirrored?: 'x' | 'y' | null;
  /** Holes for the pins that hold a two-sided part. */
  readonly pins?: { readonly at: readonly { readonly x: number; readonly y: number }[]; readonly diameter: number };
  /** Where a job longer than the machine is split, across the stock. */
  readonly seams?: { readonly axis: 'x' | 'y'; readonly at: readonly number[] };
  /** Toolpaths to draw; `on` ones are drawn stronger (the row picked in the panel). */
  readonly paths: readonly { readonly moves: readonly Move[]; readonly on: boolean }[];
  /** Curves of the shape the stock is sized from, drawn as picked. */
  readonly shapeIds?: readonly string[];
  /** Outlines of picked areas that crossing lines bound, drawn as picked. */
  readonly outlines?: readonly (readonly Vec[])[];
  /** Nested jobs: the sheets that aren't on the machine now, with their numbers. */
  readonly sheets?: readonly SheetBox[];
  /** Mirrored art on the plugs' stock. It follows the drawing and can't be picked. */
  readonly art?: readonly { readonly board: string; readonly lines: readonly (readonly Vec[])[] }[];
  /** Names over the boards and sheets; clicking one opens it, dragging one moves its board. */
  readonly labels?: readonly BoardLabel[];
  /** A layout being tried, drawn over a faded sketch. */
  readonly nest?: { readonly sheets: readonly SheetBox[]; readonly lines: readonly (readonly Vec[])[] };
}

export interface BoardLabel {
  /** The board, or null in a job with just the one stock. */
  readonly board: string | null;
  /** Which of its sheets, or null when it has one. */
  readonly sheet: number | null;
  readonly text: string;
  /** The one open now. */
  readonly on: boolean;
  /** Back left corner of the stock, mm. */
  readonly at: Vec;
}

const LABEL_FONT = `600 11px ${theme.font}`;
let measure: CanvasRenderingContext2D | null = null;

/** The label under a spot on the screen, or null. */
export function labelAt(cam: Camera2D, size: Size, labels: readonly BoardLabel[], s: Vec): BoardLabel | null {
  measure ??= document.createElement('canvas').getContext('2d');
  if (!measure) return null;
  measure.font = LABEL_FONT;
  for (const l of labels) {
    const [x, y] = worldToScreen(cam, size, l.at[0], l.at[1]);
    if (s[0] >= x - 4 && s[0] <= x + measure.measureText(l.text).width + 4 && s[1] >= y - 20 && s[1] <= y - 2) return l;
  }
  return null;
}

export interface SheetBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  /** Shown at the sheet's back left corner; empty where a label says it. */
  readonly name: string;
  readonly board?: string;
}

/** Picking for the CAM panel: a point (snapping to the sketch and extra spots), or a rectangle dragged out. */
export type CamPick =
  | { readonly kind: 'point'; readonly snaps: readonly SnapTarget[]; onPoint(t: SnapTarget): void }
  /** Click a closed shape, on its outline or inside it. `tol` is a few pixels in mm. */
  | { readonly kind: 'shape'; onShape(p: Vec, tol: number): void }
  | { readonly kind: 'rect'; onRect(a: Vec, b: Vec): void }
  /** Paint over the picture being traced. `radius` is in mm. */
  | { readonly kind: 'brush'; readonly radius: number; onStroke(points: readonly Vec[]): void }
  /** Click a line; `lineAt` names the one a spot means. */
  | { readonly kind: 'line'; lineAt(p: Vec): string | null; onLine(id: string): void };

export const STOCK_COLOR = '#B07A3B';
export const PATH_COLOR = '#177274';

/** Toolpaths thinned for the 2D view, kept while their moves are. */
const thinned = new WeakMap<readonly Move[], readonly Move[]>();

/**
 * The same path seen from above with far fewer points: moves that carry on
 * along one line, as 3D carving makes by the thousand, become one.
 */
export function fromAbove(moves: readonly Move[]): readonly Move[] {
  const old = thinned.get(moves);
  if (old) return old;
  const out: Move[] = [];
  for (const m of moves) {
    const b = out[out.length - 1];
    const a = out[out.length - 2];
    if (a && b && (m.kind === 'rapid') === (b.kind === 'rapid')) {
      const [ux, uy, vx, vy] = [b.x - a.x, b.y - a.y, m.x - b.x, m.y - b.y];
      const off = Math.abs(ux * vy - uy * vx);
      // On the line through the last two points, and not turning back on it.
      if (off <= 1e-4 * Math.hypot(ux, uy) && ux * vx + uy * vy >= 0) {
        out[out.length - 1] = m;
        continue;
      }
    }
    out.push(m);
  }
  thinned.set(moves, out);
  return out;
}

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

const PARTS = [0, 0.5, 1] as const;

/** Where zero is on a board being set up, and every spot on that face it can go, for the 3D view. */
export function zeroMarks(stock: Stock, box: StockBox, side: Side): SetupMarks {
  const put = (s: Stock, b: StockBox) => {
    const { at, turned } = zeroOnBoard(s, b, side);
    return { at: [at.x, at.y, at.z] as const, turned };
  };
  const now = put(stock, box);
  const axis = now.turned?.axis;
  return {
    zero: { at: now.at, dirs: [axis === 'x' ? -1 : 1, axis === 'y' ? -1 : 1, axis ? -1 : 1] },
    spots: PARTS.flatMap((fy) =>
      PARTS.map((fx) => {
        const xyZero = { kind: 'anchor', fx, fy } as const;
        const zero = { x: box.minX + fx * (box.maxX - box.minX), y: box.minY + fy * (box.maxY - box.minY), z: box.zero.z };
        return { fx, fy, at: put({ ...stock, xyZero }, { ...box, zero }).at, on: stock.xyZero.kind === 'anchor' && stock.xyZero.fx === fx && stock.xyZero.fy === fy };
      }),
    ),
  };
}

/** The overlay with one board drawn somewhere else, while it is being dragged. Its toolpaths wait for the drop. */
export function boardMoved(o: CamOverlay, board: string, [dx, dy]: Vec): CamOverlay {
  const shift = <T extends { minX: number; minY: number; maxX: number; maxY: number }>(b: T): T => ({ ...b, minX: b.minX + dx, minY: b.minY + dy, maxX: b.maxX + dx, maxY: b.maxY + dy });
  const open = o.labels?.some((l) => l.board === board && l.on) ?? false;
  return {
    ...o,
    stock: open && o.stock ? shift(o.stock) : o.stock,
    zero: open && o.zero ? [o.zero[0] + dx, o.zero[1] + dy] : o.zero,
    paths: open ? [] : o.paths,
    ...(open && o.seams ? { seams: undefined, pins: undefined } : {}),
    sheets: o.sheets?.map((s) => (s.board === board ? shift(s) : s)),
    labels: o.labels?.map((l) => (l.board === board ? { ...l, at: [l.at[0] + dx, l.at[1] + dy] } : l)),
  };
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
    if (o.seams) {
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      for (const at of o.seams.at) {
        const [sx, sy] = worldToScreen(cam, size, at, at);
        if (o.seams.axis === 'x') {
          ctx.moveTo(sx, ay);
          ctx.lineTo(sx, by);
        } else {
          ctx.moveTo(ax, sy);
          ctx.lineTo(bx, sy);
        }
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  for (const p of o.pins?.at ?? []) {
    const [x, y] = worldToScreen(cam, size, p.x, p.y);
    const [ex] = worldToScreen(cam, size, p.x + o.pins!.diameter / 2, p.y);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = STOCK_COLOR;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(2, ex - x), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  if (o.art?.length) {
    ctx.strokeStyle = theme.text;
    ctx.globalAlpha = 0.6;
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 3]);
    ctx.beginPath();
    for (const { lines } of o.art)
      for (const line of lines)
        line.forEach((p, i) => {
          const [x, y] = worldToScreen(cam, size, p[0], p[1]);
          if (i) ctx.lineTo(x, y);
          else ctx.moveTo(x, y);
        });
    ctx.stroke();
    ctx.setLineDash([]);
  }
  for (const l of o.labels ?? []) {
    const [x, y] = worldToScreen(cam, size, l.at[0], l.at[1]);
    ctx.fillStyle = STOCK_COLOR;
    ctx.globalAlpha = l.on ? 1 : 0.7;
    ctx.font = LABEL_FONT;
    ctx.fillText(l.text, x, y - 6);
  }
  ctx.globalAlpha = 1;
  for (const pass of [false, true]) {
    for (const p of o.paths) {
      if (p.on !== pass) continue;
      ctx.strokeStyle = PATH_COLOR;
      ctx.globalAlpha = p.on ? 1 : 0.55;
      ctx.lineWidth = p.on ? 1.6 : 1;
      ctx.beginPath();
      let pen = false;
      for (const m of fromAbove(p.moves)) {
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
    arrow(o.mirrored === 'x' ? -1 : 1, 0, theme.axisX, 'X');
    arrow(0, o.mirrored === 'y' ? 1 : -1, theme.axisY, 'Y');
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
