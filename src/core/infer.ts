// What a shape as drawn already is: lines that are level or upright, square
// corners, smooth joins. Added as constraints the first time a shape gets a
// dimension or constraint, so a rectangle stays a rectangle when its width is
// typed. Shapes that are never dimensioned stay free.

import { angleOf, cross, dot, sub, type Vec } from './geometry';
import { curveEnds, curvePointIds, type BilldDocument, type GeometricKind, type SketchCurve } from './model';
import { refPoints } from './constraints';

/** Bigger drawings than this are artwork, not something to hold square. */
const MAX_CURVES = 60;
/** Radians. Drawn and typed shapes are exact; a hand-placed line that is nearly level stays as it is. */
const EXACT = 1e-6;

export interface Inferred {
  readonly kind: GeometricKind;
  readonly refs: readonly string[];
}

/** The constraints that already hold on the shapes `refs` belong to, for those shapes that have none yet. */
export function inferred(doc: BilldDocument, refs: readonly string[]): Inferred[] {
  const { sketch } = doc;
  const held = new Set(Object.values(doc.constraints).flatMap((c) => c.refs.flatMap((r) => refPoints(sketch, r))));
  const at = new Map<string, SketchCurve[]>();
  for (const c of Object.values(sketch.curves)) for (const p of curvePointIds(c)) at.set(p, [...(at.get(p) ?? []), c]);

  const out: Inferred[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    const shape = joined(at, refPoints(sketch, ref));
    if (shape.length === 0 || shape.length > MAX_CURVES || shape.some((c) => seen.has(c.id))) continue;
    for (const c of shape) seen.add(c.id);
    if (shape.some((c) => curvePointIds(c).some((p) => held.has(p)))) continue;
    out.push(...holding(doc, shape));
  }
  return out;
}

/** What holds on curves just drawn: on their own and where they meet others. Constraints between the others are left alone. */
export function inferredFor(doc: BilldDocument, made: readonly string[]): Inferred[] {
  const own = new Set(made);
  const ends = new Set(made.flatMap((id) => curvePointIds(doc.sketch.curves[id]!)));
  const near = Object.values(doc.sketch.curves).filter((c) => own.has(c.id) || curvePointIds(c).some((p) => ends.has(p)));
  return made.length > MAX_CURVES ? [] : holding(doc, near).filter((c) => c.refs.some((id) => own.has(id)));
}

function joined(at: ReadonlyMap<string, readonly SketchCurve[]>, from: readonly string[]): SketchCurve[] {
  const curves = new Map<string, SketchCurve>();
  const todo = [...from];
  const done = new Set(todo);
  for (let p = todo.pop(); p !== undefined; p = todo.pop()) {
    for (const c of at.get(p) ?? []) {
      curves.set(c.id, c);
      for (const q of curvePointIds(c)) {
        if (done.has(q)) continue;
        done.add(q);
        todo.push(q);
      }
    }
  }
  return [...curves.values()];
}

function holding(doc: BilldDocument, shape: readonly SketchCurve[]): Inferred[] {
  const xy = (id: string): Vec => [doc.sketch.points[id]!.x, doc.sketch.points[id]!.y];
  /** Direction a line or arc leaves its end `p`, or null for the other kinds. */
  const leaving = (c: SketchCurve, p: string): Vec | null => {
    if (c.kind === 'line') return unit(sub(xy(c.a === p ? c.b : c.a), xy(p)));
    if (c.kind !== 'arc') return null;
    const a = angleOf(xy(c.center), xy(p));
    return c.start === p ? [-Math.sin(a), Math.cos(a)] : [Math.sin(a), -Math.cos(a)];
  };

  const out: Inferred[] = [];
  const level = new Set<string>();
  for (const c of shape) {
    if (c.kind !== 'line') continue;
    const d = leaving(c, c.a)!;
    const kind = Math.abs(d[1]) < EXACT ? 'horizontal' : Math.abs(d[0]) < EXACT ? 'vertical' : null;
    if (!kind) continue;
    level.add(c.id);
    out.push({ kind, refs: [c.id] });
  }
  const ends = new Map<string, SketchCurve[]>();
  for (const c of shape) for (const p of curveEnds(c) ?? []) ends.set(p, [...(ends.get(p) ?? []), c]);
  for (const [p, meet] of ends) {
    if (meet.length !== 2 || meet[0] === meet[1]) continue;
    const [a, b] = meet as [SketchCurve, SketchCurve];
    const [u, v] = [leaving(a, p), leaving(b, p)];
    if (!u || !v) continue;
    if (a.kind === 'line' && b.kind === 'line') {
      if (Math.abs(dot(u, v)) < EXACT && !(level.has(a.id) && level.has(b.id))) out.push({ kind: 'perpendicular', refs: [a.id, b.id] });
    } else if (Math.abs(cross(u, v)) < EXACT && dot(u, v) < 0) out.push({ kind: 'tangent', refs: [a.id, b.id] });
  }
  return out;
}

const unit = (v: Vec): Vec => {
  const l = Math.hypot(v[0], v[1]);
  return l > 0 ? [v[0] / l, v[1] / l] : [0, 0];
};
