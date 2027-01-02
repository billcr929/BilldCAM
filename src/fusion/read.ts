// The .billdparts file the Fusion add-in writes (fusion-addin/BilldCAM). It
// holds what the add-in read from the design and nothing worked out from it.
// Lengths are mm. Each body is in its own axes: its biggest flat face is
// level, x runs along that face's longest straight edge, and the box around
// the body has its corner at 0,0,0.

import type { Vec } from '../core/geometry';

export const PARTS_EXTENSION = 'billdparts';

/** A curve seen from straight above. */
export type FusionCurve =
  | { readonly t: 'line'; readonly a: Vec; readonly b: Vec }
  /** `m` is a point on the arc between its ends `a` and `b`. */
  | { readonly t: 'arc'; readonly c: Vec; readonly r: number; readonly a: Vec; readonly b: Vec; readonly m: Vec }
  | { readonly t: 'circle'; readonly c: Vec; readonly r: number }
  /** Degree, knots, control points and, for a rational curve, their weights. */
  | { readonly t: 'nurbs'; readonly d: number; readonly k: readonly number[]; readonly p: readonly Vec[]; readonly w?: readonly number[] }
  | { readonly t: 'poly'; readonly p: readonly Vec[] };

/** A face that isn't a straight wall. */
export interface FusionFace {
  /** Level, or sloped or rounded. */
  readonly flat: boolean;
  /** Faces up; else down. */
  readonly up: boolean;
  /** Lowest and highest point of its edges. */
  readonly z: readonly [number, number];
  readonly edges: readonly FusionCurve[];
}

export interface FusionBody {
  readonly name: string;
  /** The component it is in; empty in the design's root. */
  readonly component: string;
  /** True when the component has no other body. */
  readonly only: boolean;
  readonly material: string;
  readonly size: readonly [number, number, number];
  /** mm³ */
  readonly volume: number;
  readonly faces: readonly FusionFace[];
}

export interface FusionSketch {
  readonly name: string;
  readonly curves: readonly FusionCurve[];
}

export interface FusionFile {
  readonly name: string;
  readonly bodies: readonly FusionBody[];
  readonly sketches: readonly FusionSketch[];
  /** What the add-in couldn't read, and why. */
  readonly skipped: readonly { readonly name: string; readonly reason: string }[];
}

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Read a .billdparts file. Throws with a plain message if it can't. */
export function parseParts(text: string): FusionFile {
  const damaged = (): never => {
    throw new Error('The file from Fusion is damaged. Send it again.');
  };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return damaged();
  }
  if (!isObject(raw) || raw.format !== 'billdcam-fusion') throw new Error('Not a file from the Fusion add-in');
  if (raw.version !== 1) throw new Error('This file is from a different version of the Fusion add-in. Use File > Install Fusion add-in, restart Fusion and send it again.');

  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : damaged());
  const obj = (v: unknown): Raw => (isObject(v) ? v : damaged());
  const str = (v: unknown): string => (typeof v === 'string' ? v : damaged());
  const flag = (v: unknown): boolean => (typeof v === 'boolean' ? v : damaged());
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : damaged());
  const more = (v: unknown): number => (num(v) > 0 ? num(v) : damaged());
  const vec = (v: unknown): Vec => (list(v).length === 2 ? [num(list(v)[0]), num(list(v)[1])] : damaged());
  const curve = (v: unknown): FusionCurve => {
    const c = obj(v);
    switch (c.t) {
      case 'line':
        return { t: 'line', a: vec(c.a), b: vec(c.b) };
      case 'arc':
        return { t: 'arc', c: vec(c.c), r: more(c.r), a: vec(c.a), b: vec(c.b), m: vec(c.m) };
      case 'circle':
        return { t: 'circle', c: vec(c.c), r: more(c.r) };
      case 'nurbs': {
        const [d, k, p] = [more(c.d), list(c.k).map(num), list(c.p).map(vec)];
        const w = c.w === undefined ? undefined : list(c.w).map(more);
        if (!Number.isInteger(d) || p.length <= d || k.length !== p.length + d + 1 || (w && w.length !== p.length) || k.some((x, i) => i > 0 && x < k[i - 1]!)) return damaged();
        return { t: 'nurbs', d, k, p, ...(w ? { w } : {}) };
      }
      case 'poly':
        return list(c.p).length > 1 ? { t: 'poly', p: list(c.p).map(vec) } : damaged();
      default:
        return damaged();
    }
  };
  const triple = (v: unknown): [number, number, number] => (list(v).length === 3 ? [more(list(v)[0]), more(list(v)[1]), more(list(v)[2])] : damaged());
  return {
    name: str(raw.name),
    bodies: list(raw.bodies).map((v) => {
      const b = obj(v);
      return {
        name: str(b.name),
        component: str(b.component),
        only: flag(b.only),
        material: str(b.material),
        size: triple(b.size),
        volume: more(b.volume),
        faces: list(b.faces).map((w) => {
          const f = obj(w);
          return { flat: flag(f.flat), up: flag(f.up), z: vec(f.z) as readonly [number, number], edges: list(f.edges).map(curve) };
        }),
      };
    }),
    sketches: list(raw.sketches).map((v) => ({ name: str(obj(v).name), curves: list(obj(v).curves).map(curve) })),
    skipped: list(raw.skipped).map((v) => ({ name: str(obj(v).name), reason: str(obj(v).reason) })),
  };
}
