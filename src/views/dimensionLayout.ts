// Turns a dimension into lines, arrows and a label spot on the screen.
// Pure: the drawing itself is in ui/SketchMarks.tsx.

import { dimensionShape, type DimensionShape } from '../core/dimensionPlace';
import { measure } from '../core/constraints';
import { add, angleOf, dot, len, mul, polar, sub, TAU, type Vec } from '../core/geometry';
import type { Dimension, Sketch } from '../core/model';
import { formatLength, type Units } from '../core/units';
import { worldToScreen, type Camera2D, type Size } from './camera2d';

export interface DimensionDrawing {
  /** SVG path for the thin lines. */
  readonly lines: string;
  /** SVG path for the arrow heads, filled. */
  readonly arrows: string;
  /** Middle of the number, screen pixels. */
  readonly label: Vec;
}

/** How far a number sits from what it measures when it hasn't been placed, pixels. */
const DEFAULT_GAP = 26;
const ARROW = 8;
const HALF = 2.6;

const f = (n: number) => n.toFixed(1);
const move = (p: Vec, q: Vec) => `M${f(p[0])} ${f(p[1])}L${f(q[0])} ${f(q[1])}`;
const arrow = (tip: Vec, d: Vec) => {
  const back = sub(tip, mul(d, ARROW));
  const n: Vec = [-d[1] * HALF, d[0] * HALF];
  const [a, b] = [add(back, n), sub(back, n)];
  return `M${f(tip[0])} ${f(tip[1])}L${f(a[0])} ${f(a[1])}L${f(b[0])} ${f(b[1])}Z`;
};
const unit = (v: Vec): Vec => (len(v) > 0 ? mul(v, 1 / len(v)) : [1, 0]);

export function layoutDimension(sketch: Sketch, d: Pick<Dimension, 'kind' | 'refs' | 'flip' | 'label'>, cam: Camera2D, size: Size): DimensionDrawing {
  const shape = dimensionShape(sketch, d);
  const at = d.label ?? defaultLabel(shape, cam);
  const s = (p: Vec): Vec => worldToScreen(cam, size, p[0], p[1]);
  const label = s(add(shape.anchor, at));
  if (shape.kind === 'linear') return linear(shape, at, label, s);
  if (shape.kind === 'radial') return radial(shape, d.kind === 'diameter', at, label, s, cam.scale);
  return angular(shape, at, s, cam.scale);
}

function defaultLabel(shape: DimensionShape, cam: Camera2D): Vec {
  const gap = DEFAULT_GAP / cam.scale;
  if (shape.kind === 'linear') return mul([-shape.dir[1], shape.dir[0]], gap);
  if (shape.kind === 'radial') return polar([0, 0], shape.r + gap, Math.PI / 4);
  const [u, v] = shape.sides;
  return mul(unit(add(u.dir, v.dir)), 1.6 * gap);
}

function linear(shape: Extract<DimensionShape, { kind: 'linear' }>, at: Vec, label: Vec, s: (p: Vec) => Vec): DimensionDrawing {
  const { anchor, dir } = shape;
  const n: Vec = [-dir[1], dir[0]];
  const base = add(anchor, mul(n, dot(at, n)));
  const along = (t: number) => add(base, mul(dir, t));
  const t = dot(at, dir);
  const ends = [along(shape.from), along(shape.to)] as const;
  let lines = move(s(along(Math.min(shape.from, shape.to, t))), s(along(Math.max(shape.from, shape.to, t))));
  shape.sides.forEach((w, i) => {
    if (!w) return;
    // Extension line: from the nearest part of what is measured to a little past the dimension line.
    const end = ends[i]!;
    const [k0, k1, k] = [dot(sub(w[0], end), n), dot(sub(w[1], end), n), 0];
    const from = k0 === k1 ? k0 : Math.min(Math.max(k, Math.min(k0, k1)), Math.max(k0, k1));
    if (Math.abs(from) < 1e-9) return;
    const [p, q] = [s(add(end, mul(n, from))), s(end)];
    const out = unit(sub(q, p));
    if (len(sub(q, p)) > 4) lines += move(add(p, mul(out, 3)), add(q, mul(out, 4)));
  });
  const [a, b] = [s(ends[0]), s(ends[1])];
  const d = unit(sub(b, a));
  // Too tight for two arrows inside: point them in from outside.
  const tight = len(sub(b, a)) < 3 * ARROW;
  if (tight) lines += move(a, sub(a, mul(d, 2 * ARROW))) + move(b, add(b, mul(d, 2 * ARROW)));
  return { lines, arrows: arrow(a, tight ? d : mul(d, -1)) + arrow(b, tight ? mul(d, -1) : d), label };
}

function radial(shape: Extract<DimensionShape, { kind: 'radial' }>, across: boolean, at: Vec, label: Vec, s: (p: Vec) => Vec, scale: number): DimensionDrawing {
  const d = unit(at);
  const inside = len(at) < shape.r;
  const edge = add(shape.anchor, mul(d, shape.r));
  const out: Vec = [d[0], -d[1]];
  if (across && inside && shape.r * scale > 2 * ARROW) {
    const far = add(shape.anchor, mul(d, -shape.r));
    return { lines: move(s(far), s(edge)), arrows: arrow(s(edge), out) + arrow(s(far), mul(out, -1)), label };
  }
  return { lines: move(inside ? s(shape.anchor) : s(edge), inside ? s(edge) : label), arrows: arrow(s(edge), inside ? out : mul(out, -1)), label };
}

function angular(shape: Extract<DimensionShape, { kind: 'angle' }>, at: Vec, s: (p: Vec) => Vec, scale: number): DimensionDrawing {
  const [u, v] = shape.sides;
  const a0 = angleOf([0, 0], u.dir);
  let sweep = angleOf([0, 0], v.dir) - a0;
  sweep -= TAU * Math.round(sweep / TAU); // the short way round
  const r = Math.max(len(at), 1 / scale);
  // Keep the number on the arc if the sides have turned away from it.
  let k = angleOf([0, 0], at) - a0;
  k -= TAU * Math.round((k - sweep / 2) / TAU);
  const t = k / sweep;
  const label = s(add(shape.anchor, polar([0, 0], r, a0 + sweep * (t > 0.05 && t < 0.95 ? t : 0.5))));
  const [p, q] = [s(polar(shape.anchor, r, a0)), s(polar(shape.anchor, r, a0 + sweep))];
  const R = f(r * scale);
  let lines = `M${f(p[0])} ${f(p[1])}A${R} ${R} 0 0 ${sweep > 0 ? 0 : 1} ${f(q[0])} ${f(q[1])}`;
  for (const side of [u, v]) {
    const from = r > side.far ? side.far : r < side.near ? side.near : null;
    if (from !== null) lines += move(s(add(shape.anchor, mul(side.dir, from))), s(add(shape.anchor, mul(side.dir, r + (4 / scale) * Math.sign(r - from)))));
  }
  const tangent = (dir: Vec, sign: number): Vec => {
    const w = sign * Math.sign(sweep);
    return [-dir[1] * w, -dir[0] * w];
  };
  const arrows = Math.abs(sweep) * r * scale > 3 * ARROW ? arrow(p, tangent(u.dir, -1)) + arrow(q, tangent(v.dir, 1)) : '';
  return { lines, arrows, label };
}

/** The number as shown: `4.000"`, `R 0.250"`, `45.0°`, in brackets for a reference. */
export function dimensionText(sketch: Sketch, d: Dimension, units: Units): string {
  const v = d.value ?? measure(sketch, d);
  const text = d.kind === 'angle' ? formatAngle(v) : `${d.kind === 'radius' ? 'R ' : d.kind === 'diameter' ? '⌀ ' : ''}${formatLength(v, units)}`;
  return d.value === null ? `(${text})` : text;
}

/** Degrees to at least one decimal, more only when they are there. */
export const formatAngle = (deg: number, withUnit = true): string => `${deg.toFixed(3).replace(/0{1,2}$/, '')}${withUnit ? '°' : ''}`;
