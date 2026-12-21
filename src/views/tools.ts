// Drawing tools: turn the clicks a user makes into a preview while drawing
// and, once enough clicks are in, into a command for the model.
// Pure functions, so every tool is unit-tested without a browser.

import { arcThrough, dist, polygonCorners, type Vec } from '../core/geometry';
import type { AddCurves, CurveInput, PointInput } from '../core/sketchCommands';
import { formatLength, type Units } from '../core/units';

export type DrawTool = 'line' | 'arc' | 'circle' | 'rect' | 'poly';
export type ToolId = 'select' | DrawTool;

export const DRAW_TOOLS: readonly DrawTool[] = ['line', 'arc', 'circle', 'rect', 'poly'];

export function isDrawTool(id: string): id is DrawTool {
  return (DRAW_TOOLS as readonly string[]).includes(id);
}

/** A click, after snapping. `pointId` is set when it landed on an existing sketch point. */
export interface Pick {
  readonly p: Vec;
  readonly pointId?: string;
}

export interface ToolOptions {
  /** Polygon sides, 3 to 64. */
  readonly sides: number;
}

export const DEFAULT_OPTIONS: ToolOptions = { sides: 6 };

/** Shapes drawn while a tool is in use. Not part of the model. */
export type PreviewShape =
  | { readonly kind: 'line'; readonly a: Vec; readonly b: Vec }
  | { readonly kind: 'circle'; readonly center: Vec; readonly r: number }
  | { readonly kind: 'arc3'; readonly start: Vec; readonly end: Vec; readonly through: Vec };

/** Clicks needed before the tool makes something. */
export function clicksNeeded(tool: DrawTool): number {
  return tool === 'arc' ? 3 : 2;
}

const input = (pick: Pick): PointInput => (pick.pointId ? { id: pick.pointId } : { x: pick.p[0], y: pick.p[1] });

function closedLoop(points: PointInput[]): AddCurves {
  const curves: CurveInput[] = points.map((_, i) => ({ kind: 'line', a: i, b: (i + 1) % points.length }));
  return { type: 'addCurves', points, curves };
}

/**
 * The command for a finished set of clicks, or an error message if the
 * clicks don't make a shape (for example a rectangle with no width).
 */
export function buildCommand(tool: DrawTool, picks: readonly Pick[], opts: ToolOptions = DEFAULT_OPTIONS): AddCurves | string {
  const [p0, p1, p2] = picks;
  if (!p0 || !p1) return 'Not enough clicks';
  switch (tool) {
    case 'line':
      if (dist(p0.p, p1.p) === 0) return 'Line has no length';
      return { type: 'addCurves', points: [input(p0), input(p1)], curves: [{ kind: 'line', a: 0, b: 1 }] };

    case 'rect': {
      const [x0, y0] = p0.p;
      const [x1, y1] = p1.p;
      if (x0 === x1 || y0 === y1) return 'Rectangle has no width or height';
      // Corners counter-clockwise from the first click.
      const corners: PointInput[] = [input(p0), { x: x1, y: y0 }, input(p1), { x: x0, y: y1 }];
      if ((x1 - x0) * (y1 - y0) < 0) [corners[1], corners[3]] = [corners[3]!, corners[1]!];
      return closedLoop(corners);
    }

    case 'circle': {
      const r = dist(p0.p, p1.p);
      if (r === 0) return 'Circle has no size';
      return { type: 'addCurves', points: [input(p0)], curves: [{ kind: 'circle', center: 0, r }] };
    }

    case 'poly': {
      const sides = Math.round(opts.sides);
      if (!(sides >= 3 && sides <= 64)) return 'Sides must be 3 to 64';
      if (dist(p0.p, p1.p) === 0) return 'Polygon has no size';
      const corners = polygonCorners(p0.p, p1.p, sides).map((c, i): PointInput => (i === 0 ? input(p1) : { x: c[0], y: c[1] }));
      return closedLoop(corners);
    }

    case 'arc': {
      if (!p2) return 'Not enough clicks';
      const arc = arcThrough(p0.p, p1.p, p2.p);
      if (!arc) return 'Arc points are in a line';
      const [s, e] = arc.swapped ? [p1, p0] : [p0, p1];
      return {
        type: 'addCurves',
        points: [{ x: arc.center[0], y: arc.center[1] }, input(s), input(e)],
        curves: [{ kind: 'arc', center: 0, start: 1, end: 2 }],
      };
    }
  }
}

/** What to draw while the user is part way through a tool, with the cursor at `cursor`. */
export function preview(tool: DrawTool, picks: readonly Pick[], cursor: Vec, opts: ToolOptions = DEFAULT_OPTIONS): PreviewShape[] {
  const [p0, p1] = picks;
  if (!p0) return [];
  switch (tool) {
    case 'line':
      return [{ kind: 'line', a: p0.p, b: cursor }];
    case 'rect': {
      const [x0, y0] = p0.p;
      const [x1, y1] = cursor;
      const c: Vec[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
      return c.map((a, i) => ({ kind: 'line', a, b: c[(i + 1) % 4]! }));
    }
    case 'circle':
      return [{ kind: 'line', a: p0.p, b: cursor }, { kind: 'circle', center: p0.p, r: dist(p0.p, cursor) }];
    case 'poly': {
      const sides = Math.max(3, Math.min(64, Math.round(opts.sides) || 3));
      const c = polygonCorners(p0.p, cursor, sides);
      return c.map((a, i) => ({ kind: 'line', a, b: c[(i + 1) % sides]! }));
    }
    case 'arc':
      if (!p1) return [{ kind: 'line', a: p0.p, b: cursor }];
      return arcThrough(p0.p, p1.p, cursor) ? [{ kind: 'arc3', start: p0.p, end: p1.p, through: cursor }] : [{ kind: 'line', a: p0.p, b: p1.p }];
  }
}

/** The size readout shown by the cursor while drawing. */
export function readout(tool: DrawTool, picks: readonly Pick[], cursor: Vec, units: Units): string {
  const [p0, p1] = picks;
  if (!p0) return '';
  const f = (mm: number) => formatLength(mm, units);
  switch (tool) {
    case 'line':
      return f(dist(p0.p, cursor));
    case 'rect':
      return `${f(Math.abs(cursor[0] - p0.p[0]))} × ${f(Math.abs(cursor[1] - p0.p[1]))}`;
    case 'circle':
      return `Ø ${f(2 * dist(p0.p, cursor))}`;
    case 'poly':
      return `R ${f(dist(p0.p, cursor))}`;
    case 'arc': {
      if (!p1) return f(dist(p0.p, cursor));
      const arc = arcThrough(p0.p, p1.p, cursor);
      return arc ? `R ${f(arc.r)}` : '';
    }
  }
}

