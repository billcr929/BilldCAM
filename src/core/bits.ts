// What each type of bit is: the sizes that describe it, which of them make
// sense, its outline, and which toolpaths can cut with it. Every screen, file
// reader and toolpath asks here, so a new type can't slip through as a flat
// end mill.

import type { CutNumbers, OpKind, ReliefOp, Tool, ToolType } from './model';

/** Types in the order the bit list groups them. `noun` is used in messages. */
export const BIT_TYPES: readonly { readonly type: ToolType; readonly label: string; readonly noun: string }[] = [
  { type: 'flat', label: 'End mill', noun: 'an end mill' },
  { type: 'bullnose', label: 'Bull nose', noun: 'a bull nose' },
  { type: 'ball', label: 'Ball nose', noun: 'a ball nose' },
  { type: 'taperball', label: 'Tapered ball nose', noun: 'a tapered ball nose' },
  { type: 'vbit', label: 'V-bit', noun: 'a V-bit' },
  { type: 'flatv', label: 'Flat-tip V-bit', noun: 'a flat-tip V-bit' },
  { type: 'roundover', label: 'Round-over', noun: 'a round-over' },
  { type: 'drill', label: 'Drill', noun: 'a drill' },
  { type: 'custom', label: 'Custom shape', noun: 'a custom shape' },
];

const info = (type: ToolType) => BIT_TYPES.find((t) => t.type === type)!;
export const bitTypeLabel = (type: ToolType): string => info(type).label;
export const isBitType = (v: unknown): v is ToolType => BIT_TYPES.some((t) => t.type === v);

/**
 * Why a toolpath can't use this bit, or null when it can. The walls and floors
 * of pockets and profiles come out right only with a flat end mill, and a
 * V-carve's depths only with a V-bit that comes to a point. Any other bit is
 * refused, never cut as if it were the right one.
 */
export function wrongBit(op: OpKind, t: Tool): string | null {
  if (op === 'relief3dRough' || op === 'relief3dFinish') return wrongFor3d(t, op);
  const want: ToolType = op === 'vcarve' ? 'vbit' : 'flat';
  if (t.type !== want) return `This needs ${info(want).noun}. ${t.name} is ${info(t.type).noun}.`;
  return want === 'vbit' && !t.angle ? `Enter the angle of ${t.name}` : null;
}

/** The sizes besides the diameter that describe each type, and what a new bit starts with. */
const SHAPE_KEYS = ['angle', 'tip', 'taper', 'radius', 'shape'] as const;
type ShapeKey = (typeof SHAPE_KEYS)[number];
const DEFAULTS: Record<ToolType, (d: number) => Partial<Pick<Tool, ShapeKey>>> = {
  flat: () => ({}),
  ball: () => ({}),
  bullnose: (d) => ({ radius: d / 8 }),
  taperball: (d) => ({ tip: d / 4, taper: 5 }),
  vbit: () => ({ angle: 60 }),
  flatv: (d) => ({ angle: 60, tip: d / 10 }),
  roundover: (d) => ({ radius: d / 4, tip: d / 2 }),
  drill: () => ({ angle: 118 }),
  custom: (d) => ({ shape: [{ h: 0, d: d / 2 }, { h: d / 2, d }] }),
};

/** The bit with only the sizes its type uses: missing ones filled in, and the diameter worked out where the others set it. */
export function tidyBit(t: Tool): Tool {
  const { angle: _a, tip: _t, taper: _p, radius: _r, shape: _s, ...rest } = t;
  const want = DEFAULTS[t.type](t.diameter);
  const out: Record<string, unknown> = { ...rest };
  for (const k of SHAPE_KEYS) if (k in want) out[k] = t[k] ?? want[k];
  const bit = out as unknown as Tool;
  return { ...bit, diameter: widest(bit) };
}

/** The widest diameter the bit cuts. Round-overs and custom shapes get it from their other sizes. */
function widest(t: Tool): number {
  if (t.type === 'roundover') return t.tip! + 2 * t.radius!;
  if (t.type === 'custom') return Math.max(0, ...t.shape!.map((p) => p.d));
  return t.diameter;
}

const pos = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v) && v > 0;
const between = (v: number | undefined, lo: number, hi: number) => v !== undefined && Number.isFinite(v) && v > lo && v < hi;

/** The sizes 3D toolpaths need to keep the shank and collet nut out of the wood, as the screens name them. */
export const REACH_SIZES = [
  ['cutLength', 'Cutting length'],
  ['shank', 'Shank diameter'],
  ['stickOut', 'Stick-out'],
  ['nut', 'Collet nut diameter'],
] as const;

/** Why a 3D toolpath can't use this bit, or null when it can. */
export function wrongFor3d(t: Tool, op: ReliefOp): string | null {
  if (op === 'relief3dRough' && t.type !== 'flat') return wrongBit('pocket', t);
  if (op === 'relief3dFinish' && t.type !== 'ball' && t.type !== 'taperball') return `This needs a ball nose. ${t.name} is ${info(t.type).noun}.`;
  const missing = REACH_SIZES.filter(([k]) => t[k] === undefined).map(([, name]) => name.toLowerCase());
  return missing.length ? `Enter ${missing.join(', ')} for ${t.name}` : null;
}

/** Why the bit's sizes don't make a bit, or null. */
export function checkBit(t: Tool): string | null {
  if (!isBitType(t.type)) return 'Unknown bit type';
  if (!pos(t.diameter)) return 'Diameter must be more than zero';
  for (const [k, name] of REACH_SIZES) if (t[k] !== undefined && !pos(t[k])) return `${name} must be more than zero`;
  switch (t.type) {
    case 'flat':
    case 'ball':
      return null;
    case 'vbit':
      // Jobs from before angles were checked may have none.
      return t.angle === undefined || between(t.angle, 0, 180) ? null : 'Angle must be between 0° and 180°';
    case 'flatv':
      if (!between(t.angle, 0, 180)) return 'Angle must be between 0° and 180°';
      return between(t.tip, 0, t.diameter) ? null : 'Tip width must be less than the diameter';
    case 'bullnose':
      return pos(t.radius) && t.radius <= t.diameter / 2 + 1e-9 ? null : 'Corner radius can’t be more than half the diameter';
    case 'taperball':
      if (!between(t.taper, 0, 60)) return 'Taper must be between 0° and 60° per side';
      return between(t.tip, 0, t.diameter) ? null : 'Tip diameter must be less than the diameter';
    case 'roundover':
      if (!pos(t.radius)) return 'Radius must be more than zero';
      if (!pos(t.tip)) return 'Tip diameter must be more than zero';
      return Math.abs(t.diameter - widest(t)) < 1e-6 ? null : 'Diameter doesn’t match the radius and tip';
    case 'drill':
      return t.angle !== undefined && between(t.angle, 0, 180 + 1e-9) ? null : 'Point angle must be 180° or less';
    case 'custom': {
      const s = t.shape;
      if (!s || s.length < 2 || s.length > MAX_POINTS) return `A custom shape needs 2 to ${MAX_POINTS} points`;
      if (!s.every((p) => Number.isFinite(p.h) && Number.isFinite(p.d) && p.d >= 0)) return 'A point of the shape is not a number';
      if (s[0]!.h !== 0) return 'The first height must be 0, the tip';
      if (s.some((p, i) => i > 0 && p.h < s[i - 1]!.h)) return 'Heights must go up from the tip';
      if (s[s.length - 1]!.h <= 0) return 'The shape has no height';
      return Math.abs(t.diameter - widest(t)) < 1e-6 ? null : 'Diameter doesn’t match the shape';
    }
  }
}

export const MAX_POINTS = 60;

const closeTo = (a: number | undefined, b: number | undefined) => a === b || (a !== undefined && b !== undefined && Math.abs(a - b) < 1e-6);

/** True when two bits cut the same shape. Names, flutes and numbers don't matter. */
export function sameShape(a: Tool, b: Tool): boolean {
  if (a.type !== b.type || !closeTo(a.diameter, b.diameter)) return false;
  const used = Object.keys(DEFAULTS[a.type](1)) as ShapeKey[];
  return used.every((k) => {
    if (k !== 'shape') return closeTo(a[k], b[k]);
    const [p, q] = [a.shape ?? [], b.shape ?? []];
    return p.length === q.length && p.every((x, i) => closeTo(x.h, q[i]!.h) && closeTo(x.d, q[i]!.d));
  });
}

/** The cutting edge from the centre of the tip up to where it is widest: [radius, height] in mm. */
export function bitOutline(t: Tool): [number, number][] {
  const R = t.diameter / 2;
  /** A quarter-round, or part of one: centre, radius, and angles from straight down (0) to sideways (90). */
  const round = (cx: number, cy: number, r: number, from: number, to: number): [number, number][] =>
    Array.from({ length: 17 }, (_, i) => {
      const a = ((from + ((to - from) * i) / 16) * Math.PI) / 180;
      return [cx + r * Math.sin(a), cy - r * Math.cos(a)];
    });
  const slope = (deg: number) => Math.tan((deg * Math.PI) / 180);
  switch (t.type) {
    case 'flat':
      return [[0, 0], [R, 0]];
    case 'ball':
      return round(0, R, R, 0, 90);
    case 'bullnose':
      return [[0, 0], ...round(R - t.radius!, t.radius!, t.radius!, 0, 90)];
    case 'taperball': {
      // The ball runs into the taper where the two are tangent.
      const r = t.tip! / 2;
      const ball = round(0, r, r, 0, 90 - t.taper!);
      const [x, y] = ball[ball.length - 1]!;
      return x < R ? [...ball, [R, y + (R - x) / slope(t.taper!)]] : ball;
    }
    case 'vbit':
      return [[0, 0], [R, R / slope((t.angle ?? 60) / 2)]];
    case 'drill':
      return [[0, 0], [R, t.angle! >= 180 ? 0 : R / slope(t.angle! / 2)]];
    case 'flatv':
      return [[0, 0], [t.tip! / 2, 0], [R, (R - t.tip! / 2) / slope(t.angle! / 2)]];
    case 'roundover': {
      // Hollow: the curve leaves the small end going up and ends going out.
      const [r, w] = [t.radius!, t.tip! / 2];
      const arc = Array.from({ length: 17 }, (_, i): [number, number] => {
        const a = (i / 16) * (Math.PI / 2);
        return [w + r * (1 - Math.cos(a)), r * Math.sin(a)];
      });
      return [[0, 0], ...arc];
    }
    case 'custom':
      return [...(t.shape![0]!.d > 0 ? [[0, 0] as [number, number]] : []), ...t.shape!.map((p): [number, number] => [p.d / 2, p.h])];
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Cutting numbers from a file, or null when one isn't a number. Their ranges are checked with the material. */
export function readCutNumbers(raw: Record<string, unknown>): CutNumbers | null {
  const out: Record<string, number> = {};
  for (const k of ['rpm', 'feed', 'plunge', 'stepdown', 'stepover']) {
    const v = raw[k];
    if (v === undefined) continue;
    if (!num(v)) return null;
    out[k] = v;
  }
  return out;
}

/** A bit from a file, rebuilt field by field, or null when it is damaged or of a type this version doesn't know. */
export function readBit(t: unknown): Tool | null {
  if (!isObj(t) || typeof t.id !== 'string' || typeof t.name !== 'string' || !isBitType(t.type) || !num(t.diameter) || !num(t.flutes) || !num(t.number)) return null;
  const out: Record<string, unknown> = { id: t.id, name: t.name, type: t.type, diameter: t.diameter };
  for (const k of ['angle', 'tip', 'taper', 'radius', 'cutLength', 'shank', 'stickOut', 'nut'] as const) if (num(t[k])) out[k] = t[k];
  if (t.shape !== undefined) {
    if (!Array.isArray(t.shape) || !t.shape.every((p) => isObj(p) && num(p.h) && num(p.d))) return null;
    out.shape = t.shape.map((p: { h: number; d: number }) => ({ h: p.h, d: p.d }));
  }
  out.flutes = t.flutes;
  out.number = t.number;
  if (typeof t.notes === 'string') out.notes = t.notes;
  if (t.start !== undefined) {
    const start = isObj(t.start) ? readCutNumbers(t.start) : null;
    if (!start) return null;
    out.start = start;
  }
  const bit = out as unknown as Tool;
  return checkBit(bit) === null ? bit : null;
}
