// The ways to draw each shape: a rectangle from a corner, its center or three
// points, and so on. Most come down to the two clicks tools.ts knows, worked
// out from the clicks made here. The first way of each shape is tools.ts as it is.

import { circleThrough, cross, dist, dot, sub, type Vec } from '../core/geometry';
import type { AddCurves, DrawnSize } from '../core/sketchCommands';
import { formatLength, type Units } from '../core/units';
import {
  TOOL_FIELDS,
  buildCommand,
  clicksNeeded,
  currentValues,
  drawnSizes,
  pickFromValues,
  preview,
  readout,
  type DrawTool,
  type FieldExprs,
  type FieldValues,
  type Pick,
  type PreviewShape,
  type ToolField,
  type ToolOptions,
} from './tools';

export type ShapeMode = 'corner' | 'center' | 'p2' | 'p3' | 'side' | 'edge';

/** Each has a picture with its clicks in src/ui/ShapeWays.tsx. */
export const SHAPE_MODES: Readonly<Record<DrawTool, readonly (readonly [ShapeMode, string])[]>> = {
  line: [],
  rect: [['corner', 'Corners'], ['center', 'Center'], ['p3', 'Angled']],
  circle: [['center', 'Center'], ['p2', 'Side to side'], ['p3', '3 on edge']],
  arc: [['p3', 'Ends first'], ['center', 'Center first']],
  // From the center to a corner, from the center to the middle of a side, or one side end to end.
  poly: [['corner', 'To corner'], ['side', 'To side'], ['edge', 'One side']],
  curve: [],
};

/** The way in use for a shape; its first one until another is picked. */
export const modeOf = (tool: DrawTool, opts: ToolOptions): ShapeMode | undefined => {
  const ways = SHAPE_MODES[tool];
  return (ways.find(([m]) => m === opts.modes?.[tool]) ?? ways[0])?.[0];
};

/** The tool and way as one word, for the ways worked out here; null for those tools.ts has. */
type Way = 'rect-center' | 'rect-p3' | 'circle-p2' | 'circle-p3' | 'arc-center' | 'poly-side' | 'poly-edge';
const wayOf = (tool: DrawTool, opts: ToolOptions): Way | null => {
  const mode = modeOf(tool, opts);
  return mode === undefined || mode === SHAPE_MODES[tool][0]![0] ? null : (`${tool}-${mode}` as Way);
};

const at = (p: Vec): Pick => ({ p });
const mid = (a: Vec, b: Vec): Vec => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const rad = (deg: number) => (deg * Math.PI) / 180;
const sidesOf = (opts: ToolOptions) => Math.max(3, Math.min(64, Math.round(opts.sides) || 3));
const clean = (v: Vec): Vec => [v[0], v[1]];

/** The two clicks of the plain tool that make the same shape. */
function plain(way: Way, a: Vec, b: Vec, opts: ToolOptions): [Vec, Vec] {
  const n = sidesOf(opts);
  switch (way) {
    case 'rect-center':
      return [[2 * a[0] - b[0], 2 * a[1] - b[1]], b];
    case 'circle-p2':
      return [mid(a, b), b];
    case 'poly-side': {
      // From the middle of a side to its end: a quarter turn, and half a side long.
      const [dx, dy] = sub(b, a);
      const t = Math.tan(Math.PI / n);
      return [a, [b[0] + dy * t, b[1] - dx * t]];
    }
    case 'poly-edge': {
      // On the left going along the edge, so its corners run counter-clockwise from the first click.
      const [dx, dy] = sub(b, a);
      const k = 1 / (2 * Math.tan(Math.PI / n));
      const [mx, my] = mid(a, b);
      return [[mx - dy * k, my + dx * k], a];
    }
    default:
      return [a, b];
  }
}

/** The corners of a rectangle from one side, and how far the cursor is from it. */
function fromSide(a: Vec, b: Vec, cursor: Vec): { corners: [Vec, Vec, Vec, Vec]; height: number } {
  const l = dist(a, b) || 1;
  const n: Vec = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
  const h = dot(sub(cursor, a), n);
  return { corners: [a, b, [b[0] + n[0] * h, b[1] + n[1] * h], [a[0] + n[0] * h, a[1] + n[1] * h]], height: h };
}

/** Where an arc about `c` from `start` ends for a cursor: on its circle, going round the side the cursor is on. */
function arcEnd(c: Vec, start: Vec, cursor: Vec): { end: Vec; ccw: boolean; degrees: number } | null {
  const r = dist(c, start);
  const d = dist(c, cursor);
  if (r === 0 || d === 0) return null;
  const [u, v] = [sub(start, c), sub(cursor, c)];
  const turn = Math.atan2(cross(u, v), dot(u, v));
  // Already on the circle: keep it exactly, so it joins a point there.
  const end: Vec = Math.abs(d - r) < 1e-9 ? clean(cursor) : [c[0] + (v[0] * r) / d, c[1] + (v[1] * r) / d];
  return { end, ccw: turn >= 0, degrees: (Math.abs(turn) * 180) / Math.PI };
}

/** `big`: the way round past half a turn, which only a typed angle asks for. */
export interface ModePick extends Pick {
  readonly big?: boolean;
}

export function modeClicks(tool: DrawTool, opts: ToolOptions): number {
  switch (wayOf(tool, opts)) {
    case null:
      return clicksNeeded(tool);
    case 'rect-p3':
    case 'circle-p3':
    case 'arc-center':
      return 3;
    default:
      return 2;
  }
}

/** The size boxes that work with this many clicks made. */
export function modeFields(tool: DrawTool, opts: ToolOptions, clicks: number): readonly ToolField[] {
  const second = clicks > 1;
  switch (wayOf(tool, opts)) {
    case 'rect-p3':
      return second
        ? [{ key: 'height', label: 'Height', kind: 'length' }]
        : [{ key: 'width', label: 'Width', kind: 'length' }, { key: 'angle', label: 'Angle', kind: 'angle' }];
    case 'arc-center':
      return second ? [{ key: 'angle', label: 'Angle', kind: 'angle' }] : [{ key: 'radius', label: 'Radius', kind: 'length' }];
    case 'circle-p3':
      return [];
    case 'poly-edge':
      return [{ key: 'length', label: 'Length', kind: 'length' }];
    default:
      return TOOL_FIELDS[tool];
  }
}

export function modeValues(tool: DrawTool, opts: ToolOptions, pts: readonly Vec[], cursor: Vec): FieldValues {
  const [a, b] = pts;
  if (!a) return {};
  switch (wayOf(tool, opts)) {
    case null:
    case 'poly-side':
      return currentValues(tool, a, cursor);
    case 'rect-center':
      return { width: 2 * Math.abs(cursor[0] - a[0]), height: 2 * Math.abs(cursor[1] - a[1]) };
    case 'circle-p2':
      return { diameter: dist(a, cursor) };
    case 'circle-p3':
      return {};
    case 'poly-edge':
      return { length: dist(a, cursor) };
    case 'rect-p3': {
      if (b) return { height: Math.abs(fromSide(a, b, cursor).height) };
      const { length, angle } = currentValues('line', a, cursor);
      return { width: length!, angle: angle! };
    }
    case 'arc-center':
      return b ? { angle: arcEnd(a, b, cursor)?.degrees ?? 0 } : { radius: dist(a, cursor) };
  }
}

/** The next click with typed sizes; what isn't typed comes from the cursor. Null when a size can't be used. */
export function modePick(tool: DrawTool, opts: ToolOptions, pts: readonly Vec[], cursor: Vec, typed: FieldValues): ModePick | null {
  const [a, b] = pts;
  if (!a) return null;
  const way = wayOf(tool, opts);
  const along = (length: number | undefined, angle?: number) =>
    pickFromValues('line', a, dist(a, cursor) > 0 ? cursor : [a[0] + 1, a[1]], { ...(length === undefined ? {} : { length }), ...(angle === undefined ? {} : { angle }) });
  switch (way) {
    case null:
    case 'poly-side':
      return pickFromValues(tool, a, cursor, typed);
    case 'rect-center': {
      const half = { ...(typed.width === undefined ? {} : { width: typed.width / 2 }), ...(typed.height === undefined ? {} : { height: typed.height / 2 }) };
      return pickFromValues('rect', a, cursor, half);
    }
    case 'circle-p2':
      return along(typed.diameter);
    case 'circle-p3':
      return null;
    case 'poly-edge':
      return along(typed.length);
    case 'rect-p3': {
      if (!b) return along(typed.width, typed.angle);
      const { corners, height } = fromSide(a, b, cursor);
      const h = typed.height ?? Math.abs(height);
      if (!(h > 0)) return null;
      if (typed.height === undefined) return at(corners[2]);
      const l = dist(a, b);
      const s = height < 0 ? -h : h;
      return at([b[0] - ((b[1] - a[1]) / l) * s, b[1] + ((b[0] - a[0]) / l) * s]);
    }
    case 'arc-center': {
      if (!b) return along(typed.radius);
      const now = arcEnd(a, b, cursor);
      if (typed.angle === undefined) return now && at(now.end);
      if (!(typed.angle > 0 && typed.angle < 360)) return null;
      const turn = rad(typed.angle) * (now && !now.ccw ? -1 : 1);
      const [ux, uy] = sub(b, a);
      const end: Vec = [a[0] + ux * Math.cos(turn) - uy * Math.sin(turn), a[1] + ux * Math.sin(turn) + uy * Math.cos(turn)];
      return { p: end, ...(typed.angle > 180 ? { big: true } : {}) };
    }
  }
}

/** Half a turn has no nearer way round, so rounding must not pick one. */
const HALF = 1e-7;

function centerArc(picks: readonly Pick[], last: ModePick): AddCurves | string {
  const [c, s] = picks as [Pick, Pick];
  const e = arcEnd(c.p, s.p, last.p);
  if (dist(c.p, s.p) === 0) return 'Arc has no radius';
  if (!e || dist(e.end, s.p) < 1e-4) return 'Arc has no length';
  const ccw = e.degrees > 180 - HALF ? true : e.ccw !== (last.big ?? false);
  const start = s.pointId ? { id: s.pointId } : { x: s.p[0], y: s.p[1] };
  const end = { x: e.end[0], y: e.end[1] };
  return {
    type: 'addCurves',
    points: [c.pointId ? { id: c.pointId } : { x: c.p[0], y: c.p[1] }, ccw ? start : end, ccw ? end : start],
    curves: [{ kind: 'arc', center: 0, start: 1, end: 2 }],
  };
}

export function modeCommand(tool: DrawTool, opts: ToolOptions, picks: readonly ModePick[]): AddCurves | string {
  const way = wayOf(tool, opts);
  if (way === null) return buildCommand(tool, picks, opts);
  const [p0, p1, p2] = picks;
  if (!p0 || !p1 || (modeClicks(tool, opts) === 3 && !p2)) return 'Not enough clicks';
  switch (way) {
    case 'rect-p3': {
      if (dist(p0.p, p1.p) === 0) return 'Rectangle has no width or height';
      const { corners, height } = fromSide(p0.p, p1.p, p2!.p);
      if (Math.abs(height) < 1e-4) return 'Rectangle has no width or height';
      const points = corners.map((p, i) => (i < 2 && picks[i]!.pointId ? { id: picks[i]!.pointId! } : { x: p[0], y: p[1] }));
      return { type: 'addCurves', points, curves: points.map((_, i) => ({ kind: 'line', a: i, b: (i + 1) % 4 })) };
    }
    case 'circle-p3': {
      const c = circleThrough(p0.p, p1.p, p2!.p);
      if (!c) return 'The points are in a line';
      return { type: 'addCurves', points: [{ x: c.center[0], y: c.center[1] }], curves: [{ kind: 'circle', center: 0, r: c.r }] };
    }
    case 'arc-center':
      return centerArc(picks, p2!);
    case 'poly-edge': {
      if (dist(p0.p, p1.p) === 0) return 'Polygon has no size';
      const [c] = plain(way, p0.p, p1.p, opts);
      const cmd = buildCommand('poly', [at(c), p0], opts);
      // The second click is a corner too: take it as it is, with the point it landed on.
      return typeof cmd === 'string' ? cmd : { ...cmd, points: cmd.points.map((p, i) => (i !== 1 ? p : p1.pointId ? { id: p1.pointId } : { x: p1.p[0], y: p1.p[1] })) };
    }
    case 'poly-side':
      if (dist(p0.p, p1.p) === 0) return 'Polygon has no size';
      return buildCommand('poly', plain(way, p0.p, p1.p, opts).map(at), opts);
    case 'rect-center':
    case 'circle-p2': {
      const [a, b] = plain(way, p0.p, p1.p, opts);
      return buildCommand(tool, [at(a), way === 'rect-center' ? p1 : at(b)], opts);
    }
  }
}

export function modePreview(tool: DrawTool, opts: ToolOptions, picks: readonly Pick[], cursor: ModePick): PreviewShape[] {
  const way = wayOf(tool, opts);
  const [p0, p1] = picks;
  if (way === null) return preview(tool, picks, cursor.p, opts);
  if (!p0) return [];
  const line: PreviewShape = { kind: 'line', a: p0.p, b: p1?.p ?? cursor.p };
  switch (way) {
    case 'rect-p3': {
      if (!p1) return [line];
      const { corners } = fromSide(p0.p, p1.p, cursor.p);
      return corners.map((a, i) => ({ kind: 'line', a, b: corners[(i + 1) % 4]! }));
    }
    case 'circle-p3': {
      const c = p1 && circleThrough(p0.p, p1.p, cursor.p);
      return c ? [{ kind: 'circle', center: c.center, r: c.r }] : [line];
    }
    case 'circle-p2':
      return [line, { kind: 'circle', center: mid(p0.p, cursor.p), r: dist(p0.p, cursor.p) / 2 }];
    case 'arc-center': {
      const e = p1 && arcEnd(p0.p, p1.p, cursor.p);
      if (!e || e.degrees < 1e-6) return [line];
      // The middle of the arc says which way round it goes.
      const ccw = e.degrees > 180 - HALF ? true : e.ccw !== (cursor.big ?? false);
      const sweep = rad(cursor.big ? 360 - e.degrees : e.degrees) * (ccw ? 0.5 : -0.5);
      const [ux, uy] = sub(p1.p, p0.p);
      const through: Vec = [p0.p[0] + ux * Math.cos(sweep) - uy * Math.sin(sweep), p0.p[1] + ux * Math.sin(sweep) + uy * Math.cos(sweep)];
      return [line, { kind: 'arc3', start: p1.p, end: e.end, through }];
    }
    default: {
      if (dist(p0.p, cursor.p) === 0) return [];
      const [a, b] = plain(way, p0.p, cursor.p, opts);
      return preview(tool, [at(a)], b, opts);
    }
  }
}

export function modeReadout(tool: DrawTool, opts: ToolOptions, picks: readonly Pick[], cursor: ModePick, units: Units): string {
  const way = wayOf(tool, opts);
  const [p0, p1] = picks;
  if (way === null) return readout(tool, picks, cursor.p, units);
  if (!p0) return '';
  const f = (mm: number) => formatLength(mm, units);
  const d = dist(p0.p, cursor.p);
  switch (way) {
    case 'rect-center':
    case 'circle-p2': {
      const [a, b] = plain(way, p0.p, cursor.p, opts);
      return readout(tool, [at(a)], b, units);
    }
    case 'rect-p3':
      return p1 ? `${f(dist(p0.p, p1.p))} × ${f(Math.abs(fromSide(p0.p, p1.p, cursor.p).height))}` : f(d);
    case 'circle-p3': {
      const c = p1 && circleThrough(p0.p, p1.p, cursor.p);
      return c ? `Ø ${f(2 * c.r)}` : p1 ? '' : f(d);
    }
    case 'arc-center': {
      const e = p1 && arcEnd(p0.p, p1.p, cursor.p);
      return !p1 ? `R ${f(d)}` : e ? `${(cursor.big ? 360 - e.degrees : e.degrees).toFixed(1)}°` : '';
    }
    case 'poly-side':
      return `R ${f(d)}`;
    case 'poly-edge':
      return f(d);
  }
}

/** Dimensions for the sizes typed (see drawnSizes). A polygon keeps none. */
export function modeSizes(tool: DrawTool, opts: ToolOptions, pts: readonly Vec[], typed: FieldValues, exprs: FieldExprs, gap: number): DrawnSize[] {
  const way = wayOf(tool, opts);
  const [a, b, c] = pts as [Vec, Vec, Vec | undefined];
  if (tool === 'poly' || way === 'circle-p3') return [];
  if (way === 'arc-center') {
    if (typed.radius === undefined) return [];
    const [ux, uy] = sub(b, a);
    const k = 1 + gap / (dist(a, b) || 1);
    return [{ kind: 'radius', curve: 0, value: typed.radius, at: [a[0] + ux * k, a[1] + uy * k], ...(exprs.radius ? { expr: exprs.radius } : {}) }];
  }
  if (way === 'rect-p3') {
    const { corners, height } = fromSide(a, b, c!);
    // Both numbers go outside: the width across from the third click, the height past the second.
    const l = dist(a, b) || 1;
    const u: Vec = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    const out = height < 0 ? gap : -gap;
    const m = mid(a, b);
    const side = mid(b, corners[2]);
    const angle = drawnSizes('line', a, b, typed.angle === undefined ? {} : { angle: typed.angle }, exprs, gap);
    return [
      ...(typed.width === undefined ? [] : [{ kind: 'distance' as const, curve: 0, value: typed.width, at: [m[0] - u[1] * out, m[1] + u[0] * out] as Vec, ...(exprs.width ? { expr: exprs.width } : {}) }]),
      ...(typed.height === undefined ? [] : [{ kind: 'distance' as const, curve: 1, value: typed.height, at: [side[0] + u[0] * gap, side[1] + u[1] * gap] as Vec, ...(exprs.height ? { expr: exprs.height } : {}) }]),
      ...angle,
    ];
  }
  const [p, q] = way === null ? [a, b] : plain(way, a, b, opts);
  return drawnSizes(tool, p, q, typed, exprs, gap);
}
