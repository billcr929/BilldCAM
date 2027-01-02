// The picture being traced and the shapes found in it, under and over the
// sketch. Shapes are kept in the picture's own pixels and drawn through the
// camera, so resizing the picture or zooming doesn't rebuild them.

import { arcSweep } from '../trace/fit';
import type { TraceResult } from '../trace/trace';
import { theme } from '../ui/theme';
import { worldToScreen, type Camera2D, type Size } from './camera2d';

export interface TraceOverlay {
  readonly image: CanvasImageSource | null;
  /** What was cleared from the picture, shown faintly under it while the brush is out. */
  readonly under?: CanvasImageSource | null;
  /** 0 hides the picture, 1 shows it in full. */
  readonly fade: number;
  /** The picture's size in traced pixels. */
  readonly width: number;
  readonly height: number;
  /** mm: bottom left corner, and mm per pixel. */
  readonly x: number;
  readonly y: number;
  readonly scale: number;
  readonly paths: TracePaths | null;
}

export interface TracePaths {
  readonly lines: Path2D;
  /** Where pieces meet: x, y, x, y … */
  readonly nodes: Float64Array;
}

export function tracePaths(r: TraceResult): TracePaths {
  const lines = new Path2D();
  const nodes: number[] = [];
  for (const layer of r.layers)
    for (const s of layer.shapes) {
      let started = false;
      for (const p of s.pieces) {
        if (p.kind === 'circle') {
          lines.moveTo(p.center[0] + p.r, p.center[1]);
          lines.arc(p.center[0], p.center[1], p.r, 0, 2 * Math.PI);
          continue;
        }
        if (!started) lines.moveTo(p.a[0], p.a[1]);
        started = true;
        nodes.push(p.a[0], p.a[1]);
        if (p.kind === 'line') lines.lineTo(p.b[0], p.b[1]);
        else if (p.kind === 'bezier') lines.bezierCurveTo(...p.c1, ...p.c2, ...p.b);
        else {
          const a0 = Math.atan2(p.a[1] - p.center[1], p.a[0] - p.center[0]);
          lines.arc(p.center[0], p.center[1], Math.hypot(p.a[0] - p.center[0], p.a[1] - p.center[1]), a0, a0 + arcSweep(p), p.turn === -1);
        }
      }
      const last = s.pieces[s.pieces.length - 1];
      if (last && last.kind !== 'circle' && !s.closed) nodes.push(last.b[0], last.b[1]);
    }
  return { lines, nodes: Float64Array.from(nodes) };
}

export function drawTrace(ctx: CanvasRenderingContext2D, cam: Camera2D, size: Size, o: TraceOverlay) {
  const [left, top] = worldToScreen(cam, size, o.x, o.y + o.height * o.scale);
  const k = o.scale * cam.scale;
  ctx.save();
  ctx.translate(left, top);
  ctx.scale(k, k);
  ctx.imageSmoothingEnabled = k < 3;
  if (o.under) {
    ctx.globalAlpha = 0.25;
    ctx.drawImage(o.under, 0, 0, o.width, o.height);
    ctx.globalAlpha = 1;
  }
  if (o.image && o.fade > 0) {
    ctx.globalAlpha = o.fade;
    ctx.drawImage(o.image, 0, 0, o.width, o.height);
    ctx.globalAlpha = 1;
  }
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 1 / k;
  ctx.strokeRect(0, 0, o.width, o.height);
  if (o.paths) {
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 1.75 / k;
    ctx.lineJoin = 'round';
    ctx.stroke(o.paths.lines);
    // Nodes only once they are far enough apart to tell one from the next.
    if (k > 1.2) {
      const r = Math.min(3, 1.2 + k / 3) / k;
      const { nodes } = o.paths;
      ctx.fillStyle = theme.accentDark;
      for (let i = 0; i < nodes.length; i += 2) ctx.fillRect(nodes[i]! - r, nodes[i + 1]! - r, 2 * r, 2 * r);
    }
  }
  ctx.restore();
}

/** The touch-up brush, and what it has gone over in this stroke. All in screen pixels. */
export function drawBrush(ctx: CanvasRenderingContext2D, points: readonly (readonly [number, number])[], at: readonly [number, number], radius: number, down: boolean) {
  ctx.save();
  if (down) {
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = ctx.fillStyle = theme.accent;
    ctx.lineWidth = 2 * radius;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(...points[0]!);
    // A click on the spot still leaves a dot: a line of no length draws its round ends.
    for (const p of points) ctx.lineTo(...p);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.strokeStyle = theme.accentDark;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(at[0], at[1], radius, 0, 2 * Math.PI);
  ctx.stroke();
  ctx.restore();
}
