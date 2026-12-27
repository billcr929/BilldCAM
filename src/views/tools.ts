// Drawing tools: turn the clicks a user makes into a preview while drawing
// and, once enough clicks are in, into a command for the model.
// Pure functions, so every tool is unit-tested without a browser.

import { arcThrough, dist, polygonCorners, type Vec } from '../core/geometry';
import type { Sketch } from '../core/model';
import type { AddCurves, CurveInput, DrawnSize, PointInput } from '../core/sketchCommands';
import { formatLength, type Units } from '../core/units';

export type DrawTool = 'line' | 'arc' | 'circle' | 'rect' | 'poly' | 'curve';
export type ToolId = 'select' | 'trim' | DrawTool;

export const DRAW_TOOLS: readonly DrawTool[] = ['line', 'arc', 'circle', 'rect', 'poly', 'curve'];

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
  /** How each shape is drawn, where it isn't the first way (see shapeModes.ts). */
  readonly modes?: Partial<Record<DrawTool, string>>;
}

export const DEFAULT_OPTIONS: ToolOptions = { sides: 6 };

/** Shapes drawn while a tool is in use. Not part of the model. */
export type PreviewShape =
  | { readonly kind: 'line'; readonly a: Vec; readonly b: Vec }
  | { readonly kind: 'circle'; readonly center: Vec; readonly r: number }
  | { readonly kind: 'arc3'; readonly start: Vec; readonly end: Vec; readonly through: Vec }
  | { readonly kind: 'bezier'; readonly a: Vec; readonly c1: Vec; readonly c2: Vec; readonly b: Vec };

/** Clicks needed before the tool makes something. */
export function clicksNeeded(tool: DrawTool): number {
  if (tool === 'curve') return Infinity; // finished with Enter, double-click, or a click on its start
  return tool === 'arc' ? 3 : 2;
}

/**
 * A smooth curve through points: one Bézier per gap, with handles set so the
 * curve flows through each point (Catmull-Rom). `closed` joins the last point
 * back to the first.
 */
export function smoothThrough(pts: readonly Vec[], closed: boolean): { a: Vec; c1: Vec; c2: Vec; b: Vec }[] {
  const n = pts.length;
  const get = (i: number): Vec => (closed ? pts[((i % n) + n) % n]! : pts[Math.max(0, Math.min(n - 1, i))]!);
  const out: { a: Vec; c1: Vec; c2: Vec; b: Vec }[] = [];
  const gaps = closed ? n : n - 1;
  for (let i = 0; i < gaps; i++) {
    const p0 = get(i - 1);
    const p1 = get(i);
    const p2 = get(i + 1);
    const p3 = get(i + 2);
    out.push({
      a: p1,
      c1: [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6],
      c2: [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6],
      b: p2,
    });
  }
  return out;
}

/** The command for a smooth curve through the clicks. Closed if the last click is back on the first. */
export function curveCommand(picks: readonly Pick[]): AddCurves | string {
  let ps = [...picks];
  // Drop repeated clicks on the same spot.
  ps = ps.filter((p, i) => i === 0 || dist(p.p, ps[i - 1]!.p) > 0);
  const closed = ps.length > 3 && dist(ps[0]!.p, ps[ps.length - 1]!.p) === 0;
  if (closed) ps = ps.slice(0, -1);
  if (ps.length < 2) return 'A curve needs two points';
  const segs = smoothThrough(ps.map((p) => p.p), closed);
  const points: PointInput[] = ps.map(input);
  const curves: CurveInput[] = segs.map((s, i) => {
    points.push({ x: s.c1[0], y: s.c1[1] }, { x: s.c2[0], y: s.c2[1] });
    return { kind: 'bezier', a: i, c1: points.length - 2, c2: points.length - 1, b: (i + 1) % ps.length };
  });
  return { type: 'addCurves', points, curves };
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
    case 'curve':
      return curveCommand(picks);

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
    case 'curve': {
      const pts = [...picks.map((p) => p.p), cursor].filter((p, i, all) => i === 0 || dist(p, all[i - 1]!) > 0);
      if (pts.length < 2) return [];
      return smoothThrough(pts, false).map((s) => ({ kind: 'bezier' as const, ...s }));
    }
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
    case 'curve':
      return '';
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


/** A size the user can type while drawing. Lengths are mm, angles degrees. */
export interface ToolField {
  readonly key: 'length' | 'angle' | 'width' | 'height' | 'diameter' | 'radius';
  readonly label: string;
  readonly kind: 'length' | 'angle';
}

export const TOOL_FIELDS: Readonly<Record<DrawTool, readonly ToolField[]>> = {
  line: [
    { key: 'length', label: 'Length', kind: 'length' },
    { key: 'angle', label: 'Angle', kind: 'angle' },
  ],
  rect: [
    { key: 'width', label: 'Width', kind: 'length' },
    { key: 'height', label: 'Height', kind: 'length' },
  ],
  circle: [{ key: 'diameter', label: 'Diameter', kind: 'length' }],
  poly: [{ key: 'radius', label: 'Radius', kind: 'length' }],
  arc: [],
  curve: [],
};

export type FieldValues = Partial<Record<ToolField['key'], number>>;

/** What each field would be with the cursor where it is, for the grey hints. */
export function currentValues(tool: DrawTool, p0: Vec, cursor: Vec): FieldValues {
  const d = dist(p0, cursor);
  switch (tool) {
    case 'curve':
      return {};
    case 'line': {
      let a = (Math.atan2(cursor[1] - p0[1], cursor[0] - p0[0]) * 180) / Math.PI;
      if (a < 0) a += 360;
      return { length: d, angle: a };
    }
    case 'rect':
      return { width: Math.abs(cursor[0] - p0[0]), height: Math.abs(cursor[1] - p0[1]) };
    case 'circle':
      return { diameter: 2 * d };
    case 'poly':
      return { radius: d };
    case 'arc':
      return {};
  }
}

/**
 * The second click for a shape with typed sizes. Anything not typed comes
 * from the cursor, which also sets the direction. Null if a size is not positive.
 */
export function pickFromValues(tool: DrawTool, p0: Vec, cursor: Vec, values: FieldValues): Pick | null {
  const cur = currentValues(tool, p0, cursor);
  const v = { ...cur, ...values };
  const dirAngle = d2r(cur.angle ?? (Math.atan2(cursor[1] - p0[1], cursor[0] - p0[0]) * 180) / Math.PI);
  const along = (len: number, angle = dirAngle): Pick => ({ p: [p0[0] + len * Math.cos(angle), p0[1] + len * Math.sin(angle)] });
  switch (tool) {
    case 'curve':
      return null;
    case 'line':
      if (!(v.length! > 0)) return null;
      return along(v.length!, d2r(v.angle ?? 0));
    case 'rect': {
      if (!(v.width! > 0 && v.height! > 0)) return null;
      const sx = cursor[0] < p0[0] ? -1 : 1;
      const sy = cursor[1] < p0[1] ? -1 : 1;
      return { p: [p0[0] + sx * v.width!, p0[1] + sy * v.height!] };
    }
    case 'circle':
      if (!(v.diameter! > 0)) return null;
      return along(v.diameter! / 2, dist(p0, cursor) > 0 ? dirAngle : 0);
    case 'poly':
      if (!(v.radius! > 0)) return null;
      return along(v.radius!, dist(p0, cursor) > 0 ? dirAngle : Math.PI / 2);
    case 'arc':
      return null;
  }
}

/** How a typed size was written, when it uses a variable. */
export type FieldExprs = Partial<Record<ToolField['key'], string>>;

/**
 * Dimensions for the sizes typed for a shape from `p0` to `p1`, to go with its
 * `addCurves`. Numbers sit `gap` mm off the shape, outside it: under and to
 * the left of a rectangle. A polygon has no centre to measure from, so its radius isn't kept.
 */
export function drawnSizes(tool: DrawTool, p0: Vec, p1: Vec, typed: FieldValues, exprs: FieldExprs, gap: number): DrawnSize[] {
  const out: DrawnSize[] = [];
  const keep = (key: ToolField['key'], kind: DrawnSize['kind'], curve: number, at: Vec, value = typed[key]) => {
    if (value === undefined) return;
    const expr = value === typed[key] ? exprs[key] : undefined;
    out.push({ kind, curve, value, at, ...(expr ? { expr } : {}) });
  };
  const [cx, cy] = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
  if (tool === 'rect') {
    // buildCommand goes round counter-clockwise from the first click.
    const right = p1[0] > p0[0];
    const up = p1[1] > p0[1];
    const bottom = right ? (up ? 0 : 1) : up ? 3 : 2;
    keep('width', 'distance', bottom, [cx, Math.min(p0[1], p1[1]) - gap]);
    keep('height', 'distance', (bottom + 3) % 4, [Math.min(p0[0], p1[0]) - gap, cy]);
  } else if (tool === 'circle') {
    const r = (dist(p0, p1) + gap) * Math.SQRT1_2;
    keep('diameter', 'diameter', 0, [p0[0] + r, p0[1] + r]);
  } else if (tool === 'line') {
    const l = dist(p0, p1) || 1;
    const [ux, uy] = [(p1[0] - p0[0]) / l, (p1[1] - p0[1]) / l];
    // On the right going along: outside a shape drawn counter-clockwise.
    keep('length', 'distance', 0, [cx + uy * gap, cy - ux * gap]);
    if (typed.angle !== undefined) {
      const a = ((typed.angle % 360) + 360) % 360;
      const turn = d2r(a > 180 ? a - 360 : a);
      // Between the line and the X axis, measured from where they meet: short of the line's start when there's room.
      const start = p0[1] / Math.sin(turn);
      const far = start > 3 * gap ? start - gap : Math.max(start, 0) + 2 * gap;
      const corner = p0[0] - start * Math.cos(turn);
      keep('angle', 'angle', 0, a % 180 === 0 ? p0 : [corner + far * Math.cos(turn / 2), far * Math.sin(turn / 2)], a > 180 ? 360 - a : a);
    }
  }
  return out;
}

/**
 * How far along a chain of lines the sketch goes: the last of `pts` still
 * reached by lines drawn from the first one. Undo and redo move it.
 */
export function chainReach(sketch: Sketch, pts: readonly Vec[]): number {
  const near = (id: string, p: Vec) => {
    const q = sketch.points[id];
    return q !== undefined && dist([q.x, q.y], p) < 1e-3;
  };
  const lines = Object.values(sketch.curves).filter((c) => c.kind === 'line');
  let i = 0;
  while (i + 1 < pts.length) {
    const [a, b] = [pts[i]!, pts[i + 1]!];
    if (!lines.some((c) => (near(c.a, a) && near(c.b, b)) || (near(c.a, b) && near(c.b, a)))) break;
    i++;
  }
  return i;
}

const d2r = (deg: number) => (deg * Math.PI) / 180;
