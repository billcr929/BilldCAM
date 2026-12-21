// The 3D model, worked out from the feature list. Never stored: it is rebuilt
// from the document whenever the document changes.
//
// BilldCAM parts are 2.5D: every step is a flat area pushed up or down. So the
// model is kept as a stack of slabs: between two heights, the part's cross
// section is the same everywhere. An extrude adds its area to the slabs it
// spans. A cut or carve removes its area from its floor all the way up, the way
// a router bit coming down from above would. Polygon maths is done by Clipper2
// in whole micrometres, so results don't drift with rounding.
//
// Heights are millimetres above the sketch (Z = 0), the model's own measuring
// system. Where the machine's Z zero sits is a stock setting, applied only to G-code.

import { ClipType, FillRule, PolyTree64, areaPaths, booleanOpWithPolyTree, difference, intersect, union, xor, type Paths64, type PolyPath64 } from 'clipper2-ts';
import type { Vec } from './geometry';
import type { BilldDocument, BuildStep, Level, Profile } from './model';
import { findLoops, type Loop } from './regions';

/** Clipper units per mm: one micrometre. */
const SCALE = 1000;
/** Areas smaller than this (mm²) count as nothing. */
const MIN_AREA = 1e-4;
/** Heights closer than this (mm) are the same height. */
const Z_TOL = 1e-6;

export interface StepResult {
  readonly id: string;
  /** Height of the step's top and bottom (floor), mm. Null when the step can't be worked out. */
  readonly top: number | null;
  readonly bottom: number | null;
  /** Why the step is red, or null when it is fine. */
  readonly error: string | null;
}

/** A flat polygon with holes, in mm. Outer counter-clockwise, holes clockwise. */
export interface Shape {
  readonly outer: readonly Vec[];
  readonly holes: readonly (readonly Vec[])[];
}

interface Slab {
  z0: number;
  z1: number;
  paths: Paths64;
}

export interface BuiltModel {
  /** One result per step, in feature-list order. */
  readonly steps: readonly StepResult[];
  /** Lowest and highest material, mm; null when nothing is built. */
  readonly zMin: number | null;
  readonly zMax: number | null;
  readonly slabs: readonly Readonly<Slab>[];
}

const area = (p: Paths64) => Math.abs(areaPaths(p)) / (SCALE * SCALE);
const toPath = (poly: readonly Vec[]) => poly.map(([x, y]) => ({ x: Math.round(x * SCALE), y: Math.round(y * SCALE) }));
const toVec = (p: { x: number; y: number }): Vec => [p.x / SCALE, p.y / SCALE];

class StepError extends Error {}

/** The flat area a step works on, or a StepError saying why it can't be found. */
function footprint(profiles: readonly Profile[], loops: ReadonlyMap<string, Loop>): Paths64 {
  if (profiles.length === 0) throw new StepError('Nothing picked');
  let out: Paths64 = [];
  for (const p of profiles) {
    const outer = loops.get(p.key);
    if (!outer) throw new StepError('A shape it used is gone; pick again');
    let piece: Paths64 = [toPath(outer.polygon)];
    if (p.kind === 'area' && p.holes.length > 0) {
      const holes = p.holes.map((h) => loops.get(h));
      if (holes.some((h) => !h)) throw new StepError('A shape it used is gone; pick again');
      piece = difference(piece, holes.map((h) => toPath(h!.polygon)), FillRule.NonZero);
    }
    out = union(out, piece, FillRule.NonZero);
  }
  if (area(out) < MIN_AREA) throw new StepError('The picked area is empty');
  return out;
}

class Stack {
  slabs: Slab[] = [];

  /** Make sure slabs cover z0..z1, adding empty ones above or below. */
  private cover(z0: number, z1: number) {
    if (this.slabs.length === 0) {
      this.slabs.push({ z0, z1, paths: [] });
      return;
    }
    const lo = this.slabs[0]!.z0;
    const hi = this.slabs[this.slabs.length - 1]!.z1;
    if (z0 < lo - Z_TOL) this.slabs.unshift({ z0, z1: lo, paths: [] });
    if (z1 > hi + Z_TOL) this.slabs.push({ z0: hi, z1, paths: [] });
  }

  /** Split the slab that z falls inside, so z is a slab boundary. */
  private split(z: number) {
    const i = this.slabs.findIndex((s) => z > s.z0 + Z_TOL && z < s.z1 - Z_TOL);
    if (i < 0) return;
    const s = this.slabs[i]!;
    this.slabs.splice(i, 1, { z0: s.z0, z1: z, paths: s.paths }, { z0: z, z1: s.z1, paths: s.paths });
  }

  add(f: Paths64, z0: number, z1: number) {
    this.cover(z0, z1);
    this.split(z0);
    this.split(z1);
    for (const s of this.slabs) if (s.z0 >= z0 - Z_TOL && s.z1 <= z1 + Z_TOL) s.paths = union(s.paths, f, FillRule.NonZero);
  }

  /** Take `f` away from height z upward. */
  cut(f: Paths64, z: number) {
    this.split(z);
    for (const s of this.slabs) if (s.z0 >= z - Z_TOL) s.paths = difference(s.paths, f, FillRule.NonZero);
  }

  /** Top of the material under `f`, or null if there is none. */
  topUnder(f: Paths64): number | null {
    for (let i = this.slabs.length - 1; i >= 0; i--) {
      const s = this.slabs[i]!;
      if (s.paths.length && area(intersect(s.paths, f, FillRule.NonZero)) > MIN_AREA) return s.z1;
    }
    return null;
  }

  /** Bottom of the material under `f`, or null if there is none. */
  bottomUnder(f: Paths64): number | null {
    for (const s of this.slabs) if (s.paths.length && area(intersect(s.paths, f, FillRule.NonZero)) > MIN_AREA) return s.z0;
    return null;
  }

  /** Drop empty slabs at the ends and join neighbours with the same cross section. */
  tidy() {
    while (this.slabs.length && area(this.slabs[0]!.paths) < MIN_AREA) this.slabs.shift();
    while (this.slabs.length && area(this.slabs[this.slabs.length - 1]!.paths) < MIN_AREA) this.slabs.pop();
    const out: Slab[] = [];
    for (const s of this.slabs) {
      const prev = out[out.length - 1];
      if (prev && Math.abs(prev.z1 - s.z0) < Z_TOL && area(xor(prev.paths, s.paths, FillRule.NonZero)) < MIN_AREA) prev.z1 = s.z1;
      else out.push({ ...s });
    }
    this.slabs = out;
  }
}

export function buildModel(doc: BilldDocument): BuiltModel {
  const loops = new Map(findLoops(doc, true).map((l) => [l.key, l]));
  const stack = new Stack();
  const results: StepResult[] = [];
  const index = new Map(doc.steps.map((s, i) => [s.id, i]));

  const levelZ = (l: Level, i: number): number => {
    if (l.kind === 'height') return l.z;
    const j = index.get(l.stepId);
    if (j === undefined) throw new StepError('It uses a step that was deleted');
    if (j >= i) throw new StepError(`It uses ${doc.steps[j]!.name}, which comes after it`);
    const r = results[j]!;
    const z = l.value === 'top' ? r.top : r.bottom;
    if (z === null) throw new StepError(`It uses ${doc.steps[j]!.name}, which has a problem`);
    return z;
  };

  doc.steps.forEach((step, i) => {
    try {
      const f = footprint(step.profiles, loops);
      const { top, bottom } = heights(step, f, stack, (l) => levelZ(l, i));
      if (top - bottom < Z_TOL) throw new StepError('It has no height');
      if (step.enabled) {
        if (step.kind === 'extrude') stack.add(f, bottom, top);
        else stack.cut(f, bottom);
      }
      results.push({ id: step.id, top, bottom, error: null });
    } catch (e) {
      if (!(e instanceof StepError)) throw e;
      results.push({ id: step.id, top: null, bottom: null, error: e.message });
    }
  });

  stack.tidy();
  const slabs = stack.slabs;
  return {
    steps: results,
    zMin: slabs.length ? slabs[0]!.z0 : null,
    zMax: slabs.length ? slabs[slabs.length - 1]!.z1 : null,
    slabs,
  };
}

function heights(step: BuildStep, f: Paths64, stack: Stack, level: (l: Level) => number): { top: number; bottom: number } {
  const up = step.kind === 'extrude';
  let start: number;
  if (step.start.kind === 'sketch') start = 0;
  else if (step.start.kind === 'top') {
    const t = stack.topUnder(f);
    if (t === null && !up) throw new StepError('There is nothing under it to cut');
    start = t ?? 0;
  } else start = level(step.start);

  let end: number;
  if (step.go.kind === 'distance') end = up ? start + step.go.d : start - step.go.d;
  else if (step.go.kind === 'upTo') {
    end = level(step.go.level);
    if (up && end <= start) throw new StepError('It ends below where it starts');
    if (!up && end >= start) throw new StepError('It ends above where it starts');
  } else {
    if (up) throw new StepError('An extrude can’t go through');
    const b = stack.bottomUnder(f);
    if (b === null) throw new StepError('There is nothing under it to cut');
    end = b;
  }
  return up ? { bottom: start, top: end } : { top: start, bottom: end };
}

function shapesOf(tree: PolyPath64, out: Shape[] = []): Shape[] {
  for (let i = 0; i < tree.count; i++) {
    const outer = tree.child(i);
    const holes: Vec[][] = [];
    for (let j = 0; j < outer.count; j++) {
      const hole = outer.child(j);
      holes.push((hole.poly ?? []).map(toVec));
      // Islands inside a hole are shapes of their own.
      shapesOf(hole, out);
    }
    out.push({ outer: (outer.poly ?? []).map(toVec), holes });
  }
  return out;
}

function shapes(op: ClipType, a: Paths64, b: Paths64): Shape[] {
  const tree = new PolyTree64();
  booleanOpWithPolyTree(op, a, b, tree, FillRule.NonZero);
  return shapesOf(tree);
}

/** The box around the model, mm, or null when nothing is built. */
export function modelBounds(model: BuiltModel): { min: [number, number, number]; max: [number, number, number] } | null {
  if (model.zMin === null || model.zMax === null) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of model.slabs) {
    for (const path of s.paths) {
      for (const p of path) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { min: [minX / SCALE, minY / SCALE, model.zMin], max: [maxX / SCALE, maxY / SCALE, model.zMax] };
}

export interface Faces {
  /** Flat faces: `up` faces look up (tops and floors), the rest look down. */
  readonly caps: readonly { readonly z: number; readonly up: boolean; readonly shapes: readonly Shape[] }[];
  /** Upright walls: each loop of each slab, from z0 to z1. Outer loops run counter-clockwise. */
  readonly walls: readonly { readonly z0: number; readonly z1: number; readonly loops: readonly (readonly Vec[])[] }[];
}

/** Every face of the model, for the 3D view. */
export function modelFaces(model: BuiltModel): Faces {
  const caps: { z: number; up: boolean; shapes: Shape[] }[] = [];
  const walls: { z0: number; z1: number; loops: Vec[][] }[] = [];
  const slabs = model.slabs;
  slabs.forEach((s, i) => {
    if (!s.paths.length) return;
    const above = slabs[i + 1] && Math.abs(slabs[i + 1]!.z0 - s.z1) < Z_TOL ? slabs[i + 1]!.paths : [];
    const below = slabs[i - 1] && Math.abs(slabs[i - 1]!.z1 - s.z0) < Z_TOL ? slabs[i - 1]!.paths : [];
    const top = shapes(ClipType.Difference, s.paths, above);
    const bottom = shapes(ClipType.Difference, s.paths, below);
    if (top.length) caps.push({ z: s.z1, up: true, shapes: top });
    if (bottom.length) caps.push({ z: s.z0, up: false, shapes: bottom });
    walls.push({ z0: s.z0, z1: s.z1, loops: s.paths.map((p) => p.map(toVec)) });
  });
  return { caps, walls };
}

/** What you see from straight above: each flat area at the height of its top, highest first. */
export function topView(model: BuiltModel): { readonly z: number; readonly shapes: readonly Shape[] }[] {
  const out: { z: number; shapes: Shape[] }[] = [];
  let higher: Paths64 = [];
  for (let i = model.slabs.length - 1; i >= 0; i--) {
    const s = model.slabs[i]!;
    if (!s.paths.length) continue;
    const seen = shapes(ClipType.Difference, s.paths, higher);
    if (seen.length) out.push({ z: s.z1, shapes: seen });
    higher = union(higher, s.paths, FillRule.NonZero);
  }
  return out;
}

/** The step's flat area in mm, for drawing it picked or in a preview. */
export function stepFootprint(doc: BilldDocument, profiles: readonly Profile[]): Shape[] | string {
  try {
    const f = footprint(profiles, new Map(findLoops(doc, true).map((l) => [l.key, l])));
    return shapes(ClipType.Union, f, []);
  } catch (e) {
    if (e instanceof StepError) return e.message;
    throw e;
  }
}
