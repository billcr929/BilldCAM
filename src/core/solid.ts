// The 3D model, worked out from the feature list. Never stored: it is rebuilt
// from the document whenever the document changes.
//
// BilldCAM parts are 2.5D: every step is a flat area pushed up or down. So the
// model is kept as a stack of slabs: between two heights, the part's cross
// section is the same everywhere. An extrude adds its area to the slabs it
// spans. A cut or carve removes its area from its floor all the way up, the way
// a router bit coming down from above would; one made from underneath removes it
// from its floor all the way down. Polygon maths is done by Clipper2
// in whole micrometres, so results don't drift with rounding.
//
// Heights are millimetres above the sketch (Z = 0), the model's own measuring
// system. Where the machine's Z zero sits is a stock setting, applied only to G-code.

import {
  ClipType,
  EndType,
  FillRule,
  JoinType,
  PolyTree64,
  areaPaths,
  booleanOpWithPolyTree,
  difference,
  inflatePaths,
  intersect,
  union,
  xor,
  type Paths64,
  type PolyPath64,
} from 'clipper2-ts';
import type { Vec } from './geometry';
import { remember } from './memo';
import type { BilldDocument, BuildStep, Level, Profile, Side } from './model';
import { withCopies } from './patterns';
import { loopTable, type LoopTable } from './areas';
import { shapesDependOn } from './regions';
import { facing, partsFromAbove, standUp, type SideBody } from './sideView';
import { sideSizes, type SideEdge } from './sides';
import type { SideSize } from './model';

/** Clipper units per mm: one micrometre. */
export const SCALE = 1000;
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

/** The flat area a step works on, with the copies patterns make of it, or a StepError saying why it can't be found. */
function footprint(doc: BilldDocument, picked: readonly Profile[], loops: LoopTable): Paths64 {
  if (picked.length === 0) throw new StepError('Nothing picked');
  const profiles = withCopies(doc, picked);
  const all: Paths64 = [];
  for (const p of profiles) {
    const outer = loops.get(p.key);
    if (!outer) throw new StepError('A shape it used is gone; pick again');
    let piece: Paths64 = [toPath(outer.polygon)];
    if (p.kind === 'area' && p.holes.length > 0) {
      const holes = p.holes.map((h) => loops.get(h));
      if (holes.some((h) => !h)) throw new StepError('A shape it used is gone; pick again');
      piece = difference(piece, holes.map((h) => toPath(h!.polygon)), FillRule.NonZero);
    }
    all.push(...piece);
  }
  // Outlines run one way and holes the other, so one union joins them all.
  const out = union(all, FillRule.NonZero);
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

  /** Turn it upside down: heights change sign. Cuts from underneath are made this way up. */
  flip() {
    this.slabs = this.slabs.map((s) => ({ z0: -s.z1, z1: -s.z0, paths: s.paths })).reverse();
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

/** The job's area for a part stood on its side, µm. */
function sideArea(s: SideSize): Paths64 {
  const [x1, y1] = [s.x + s.w + 2 * s.margin, s.y + s.l + 2 * s.margin];
  return [toPath([[s.x, s.y], [x1, s.y], [x1, y1], [s.x, y1]])];
}

/** The parts as drawn, without the ones stood on their side; carved slopes are left out, as they are for CAM. */
function drawnSlabs(doc: BilldDocument): readonly Slab[] {
  return runSteps({ ...doc, steps: doc.steps.map((s) => (s.kind === 'carve' && s.enabled ? { ...s, enabled: false } : s)) }, 'drawn', false).stack.slabs;
}

/**
 * The part a side setup shows, stood up, or null when its edge isn't on the
 * outside of a part any more. `solid` is the form that is cut (see standUp).
 */
function standUpFrom(doc: BilldDocument, slabs: readonly Slab[], parts: readonly Paths64[], s: Pick<SideSize, 'edge' | 'turned'>, solid: boolean): SideBody | null {
  const c = doc.sketch.curves[s.edge];
  if (c?.kind !== 'line') return null;
  const [a, b] = [doc.sketch.points[c.a]!, doc.sketch.points[c.b]!];
  const f = facing(parts, [a.x, a.y], [b.x, b.y]);
  return f && standUp(slabs, f, s.turned, solid);
}

/** Every side setup's part, stood up, in the order asked. */
export function stoodUp(doc: BilldDocument, sizes: readonly Pick<SideSize, 'edge' | 'turned'>[]): (SideBody | null)[] {
  const slabs = drawnSlabs(doc);
  const parts = partsFromAbove(slabs);
  return sizes.map((s) => standUpFrom(doc, slabs, parts, s, true));
}

/** The lines a side can be picked by: straight ones on the outside of a part. */
export function sideEdges(doc: BilldDocument): SideEdge[] {
  const parts = partsFromAbove(drawnSlabs(doc));
  const shown = new Set(sideSizes(doc).flatMap((s) => s.curves));
  return Object.values(doc.sketch.curves).flatMap((c) => {
    if (c.kind !== 'line' || shown.has(c.id)) return [];
    const [p, q] = [doc.sketch.points[c.a]!, doc.sketch.points[c.b]!];
    const [a, b]: [Vec, Vec] = [[p.x, p.y], [q.x, q.y]];
    return facing(parts, a, b) ? [{ id: c.id, a, b }] : [];
  });
}

/** `forCam`: parts stood on their side keep full wood wherever a side is curved or slanted (see standUp). */
export function buildModel(doc: BilldDocument, forCam = false): BuiltModel {
  return Object.isFrozen(doc.sketch) ? knownModel(doc, forCam) : build(doc, forCam);
}

const knownModel = remember(6, (doc: BilldDocument, forCam: boolean) => [forCam, doc.steps, doc.patterns, ...shapesDependOn(doc, true), ...sideSizes(doc)], build);

function build(doc: BilldDocument, forCam: boolean): BuiltModel {
  const { stack, results } = runSteps(doc, 'all', forCam);
  stack.tidy();
  const slabs = stack.slabs;
  return {
    steps: results,
    zMin: slabs.length ? slabs[0]!.z0 : null,
    zMax: slabs.length ? slabs[slabs.length - 1]!.z1 : null,
    slabs,
  };
}

/**
 * Runs the feature list. Steps drawn on a side setup work on the part standing
 * there, so they come after all the others (`drawn` leaves them out).
 */
function runSteps(doc: BilldDocument, which: 'all' | 'drawn', forCam: boolean): { stack: Stack; results: StepResult[] } {
  const loops = loopTable(doc);
  const stack = new Stack();
  const results: StepResult[] = [];
  const sides = sideSizes(doc).filter((s) => s.w > 0);
  const index = new Map(doc.steps.map((s, i) => [s.id, i]));

  const levelZ = (l: Level, i: number): number => {
    if (l.kind === 'height') return l.z;
    const j = index.get(l.stepId);
    if (j === undefined) throw new StepError('It uses a step that was deleted');
    if (j >= i) throw new StepError(`It uses ${doc.steps[j]!.name}, which comes after it`);
    const r = results[j];
    if (!r) throw new StepError(`It uses ${doc.steps[j]!.name}, which is on a side setup`);
    const z = l.value === 'top' ? r.top : r.bottom;
    if (z === null) throw new StepError(`It uses ${doc.steps[j]!.name}, which has a problem`);
    return z;
  };

  /** On a side setup, on the drawn parts, or both. */
  const placeOf = (step: BuildStep): 'side' | 'drawn' | 'both' => {
    if (!sides.length) return 'drawn';
    try {
      const f = footprint(doc, step.profiles, loops);
      const on = sides.reduce((sum, s) => sum + area(intersect(f, sideArea(s), FillRule.NonZero)), 0);
      return on < MIN_AREA ? 'drawn' : area(f) - on < MIN_AREA + area(f) * 1e-6 ? 'side' : 'both';
    } catch (e) {
      if (e instanceof StepError) return 'drawn';
      throw e;
    }
  };

  const runStep = (step: BuildStep, i: number) => {
    // From underneath: the same work, done with the part upside down.
    const under = step.side === 'bottom' && step.kind !== 'extrude';
    if (under) stack.flip();
    try {
      const f = footprint(doc, step.profiles, loops);
      const { top, bottom } = heights(step, f, stack, (l) => (under ? -levelZ(l, i) : levelZ(l, i)));
      if (top - bottom < Z_TOL) throw new StepError('It has no height');
      if (step.enabled) {
        if (step.kind === 'extrude') stack.add(f, bottom, top);
        else if (step.kind === 'carve' && (step.wallAngle ?? 0) > 0) carveTapered(stack, f, top, bottom, step.wallAngle!);
        else stack.cut(f, bottom);
      }
      results[i] = under ? { id: step.id, top: -bottom, bottom: -top, error: null } : { id: step.id, top, bottom, error: null };
    } catch (e) {
      if (!(e instanceof StepError)) throw e;
      results[i] = { id: step.id, top: null, bottom: null, error: e.message };
    } finally {
      if (under) stack.flip();
    }
  };

  const later: number[] = [];
  doc.steps.forEach((step, i) => {
    const place = placeOf(step);
    if (place === 'drawn') runStep(step, i);
    else if (place === 'side') later.push(i);
    else results[i] = { id: step.id, top: null, bottom: null, error: 'It is on two stock setups' };
  });
  if (which === 'drawn' || !sides.length) return { stack, results };

  // Stand the parts up beside the others, then work on them.
  const carved = doc.steps.some((s) => s.kind === 'carve' && s.enabled);
  const slabs = carved ? drawnSlabs(doc) : stack.slabs.map((s) => ({ ...s }));
  const parts = partsFromAbove(slabs);
  for (const s of sides) {
    const body = standUpFrom(doc, slabs, parts, s, forCam);
    const [dx, dy] = [Math.round((s.x + s.margin) * SCALE), Math.round((s.y + s.margin) * SCALE)];
    for (const b of body?.slabs ?? []) stack.add(b.paths.map((path) => path.map((p) => ({ x: p.x + dx, y: p.y + dy }))), b.z0, b.z1);
  }
  for (const i of later) runStep(doc.steps[i]!, i);
  return { stack, results };
}

/** The model upside down: each height z becomes zSum - z. Seen from above, so left and right stay put. */
export function flipModel(model: BuiltModel, zSum = 0): BuiltModel {
  const z = (v: number | null) => (v === null ? null : zSum - v);
  return {
    steps: model.steps.map((s) => ({ ...s, top: z(s.bottom), bottom: z(s.top) })),
    zMin: z(model.zMax),
    zMax: z(model.zMin),
    slabs: model.slabs.map((s) => ({ z0: zSum - s.z1, z1: zSum - s.z0, paths: s.paths })).reverse(),
  };
}

/** The height a step stops at: an extrude's top, or the floor of a cut (above its opening when cut from underneath). */
export function stepFace(s: Pick<BuildStep, 'kind' | 'side'>): 'top' | 'bottom' {
  return s.kind === 'extrude' || s.side === 'bottom' ? 'top' : 'bottom';
}

/** Height of each layer of a sloped carve wall, mm. Smaller looks smoother and costs more. */
const TAPER_STEP = 0.1;
const TAPER_MAX_LAYERS = 60;

/**
 * A carve whose walls lean in like a V-bit: at each depth below the top, the cut
 * is the area shrunk by depth × tan(angle). Narrow parts close up before the
 * floor; wide parts reach it and are flat there. Material above the start is
 * cleared, as for any cut. The slope is built as thin layers, fine enough to
 * look and measure right.
 */
function carveTapered(stack: Stack, f: Paths64, top: number, bottom: number, angleDeg: number) {
  const depth = top - bottom;
  const n = Math.min(TAPER_MAX_LAYERS, Math.max(1, Math.ceil(depth / TAPER_STEP)));
  const slope = Math.tan((angleDeg * Math.PI) / 180);
  // Anything standing above where the carve starts is cleared first, as for any cut.
  stack.cut(f, top);
  for (let k = 0; k < n; k++) {
    // Layer k runs from (k+1)/n down; its width is taken at its middle depth.
    const zLow = top - (depth * (k + 1)) / n;
    const inset = ((k + 0.5) / n) * depth * slope;
    const r = inset > 0 ? inflatePaths(f, -inset * SCALE, JoinType.Round, EndType.Polygon) : f;
    if (area(r) < MIN_AREA) break;
    stack.cut(r, zLow);
  }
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
  /**
   * Flat faces: `up` faces look up (tops and floors), the rest look down.
   * `edge` is false for the thin steps of a sloped wall, which are drawn without outlines.
   */
  readonly caps: readonly { readonly z: number; readonly up: boolean; readonly edge: boolean; readonly shapes: readonly Shape[] }[];
  /** Upright walls: each loop of each slab, from z0 to z1. Outer loops run counter-clockwise. */
  readonly walls: readonly { readonly z0: number; readonly z1: number; readonly edge: boolean; readonly loops: readonly (readonly Vec[])[] }[];
}

/** Every face of the model, for the 3D view. */
export function modelFaces(model: BuiltModel): Faces {
  const caps: { z: number; up: boolean; edge: boolean; shapes: Shape[] }[] = [];
  const walls: { z0: number; z1: number; edge: boolean; loops: Vec[][] }[] = [];
  const slabs = model.slabs;
  // A step of a sloped wall is a slab no taller than one taper layer.
  const thick = (s: Slab | undefined) => !!s && s.z1 - s.z0 > TAPER_STEP * 1.5;
  slabs.forEach((s, i) => {
    if (!s.paths.length) return;
    const up = slabs[i + 1] && Math.abs(slabs[i + 1]!.z0 - s.z1) < Z_TOL ? slabs[i + 1] : undefined;
    const down = slabs[i - 1] && Math.abs(slabs[i - 1]!.z1 - s.z0) < Z_TOL ? slabs[i - 1] : undefined;
    const top = shapes(ClipType.Difference, s.paths, up?.paths ?? []);
    const bottom = shapes(ClipType.Difference, s.paths, down?.paths ?? []);
    if (top.length) caps.push({ z: s.z1, up: true, edge: thick(s) || thick(up), shapes: top });
    if (bottom.length) caps.push({ z: s.z0, up: false, edge: thick(s) || thick(down), shapes: bottom });
    walls.push({ z0: s.z0, z1: s.z1, edge: thick(s), loops: s.paths.map((p) => p.map(toVec)) });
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

/**
 * For painting the view from above: every slab's whole cross section at the
 * height of its top, lowest first. Painted in order, each covers what is under
 * it, so neighbouring depths meet with no gaps between them.
 */
export function depthLayers(model: BuiltModel): { readonly z: number; readonly shapes: readonly Shape[] }[] {
  return model.slabs.filter((s) => s.paths.length).map((s) => ({ z: s.z1, shapes: shapes(ClipType.Union, s.paths, []) }));
}

/** The step's flat area in Clipper units (µm), or null when it can't be found. */
export function stepPaths(doc: BilldDocument, profiles: readonly Profile[], loops: LoopTable = loopTable(doc)): Paths64 | null {
  try {
    return footprint(doc, profiles, loops);
  } catch (e) {
    if (e instanceof StepError) return null;
    throw e;
  }
}

/**
 * The height of the material the whole of this area stands on, or null when
 * any of it is over nothing or it lies across different heights.
 */
export function standsOn(doc: BilldDocument, profiles: readonly Profile[], model: BuiltModel): number | null {
  const f = stepPaths(doc, profiles);
  if (!f) return null;
  for (let i = model.slabs.length - 1; i >= 0; i--) {
    const s = model.slabs[i]!;
    const there = s.paths.length ? area(intersect(f, s.paths, FillRule.NonZero)) : 0;
    if (there > MIN_AREA) return area(f) - there < MIN_AREA ? s.z1 : null;
  }
  return null;
}

/** The step's flat area in mm, for drawing it picked or in a preview. */
export function stepFootprint(doc: BilldDocument, profiles: readonly Profile[]): Shape[] | string {
  try {
    const f = footprint(doc, profiles, loopTable(doc));
    return shapes(ClipType.Union, f, []);
  } catch (e) {
    if (e instanceof StepError) return e.message;
    throw e;
  }
}

function shapeContains(s: Shape, p: Vec): boolean {
  const inside = (poly: readonly Vec[]) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i]!;
      const b = poly[j]!;
      if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
    }
    return c;
  };
  return inside(s.outer) && !s.holes.some(inside);
}

/**
 * The face you see from above (or from underneath) at point p, as a value a step can start from or go to:
 * the latest step above `before` whose top (extrude) or floor (cut, carve) is that face.
 * A face no step names (it can happen where steps overlap) comes back as its height.
 * Null where nothing is built.
 */
export function faceAt(doc: BilldDocument, p: Vec, before: number = doc.steps.length, side: Side = 'top'): Level | null {
  const earlier = { ...doc, steps: doc.steps.slice(0, before) };
  const model = buildModel(earlier);
  const under = side === 'bottom';
  const seen = topView(under ? flipModel(model) : model).find((l) => l.shapes.some((s) => shapeContains(s, p)));
  if (!seen) return null;
  const level = { z: under ? -seen.z : seen.z };
  const loops = loopTable(doc);
  const here: Paths64 = [toPath([[p[0] - 0.001, p[1] - 0.001], [p[0] + 0.001, p[1] - 0.001], [p[0] + 0.001, p[1] + 0.001], [p[0] - 0.001, p[1] + 0.001]])];
  for (let j = earlier.steps.length - 1; j >= 0; j--) {
    const s = earlier.steps[j]!;
    const r = model.steps[j]!;
    if (!s.enabled || r.error || r.top === null || r.bottom === null) continue;
    // From underneath an extrude shows its bottom.
    const value = s.kind === 'extrude' ? (under ? 'bottom' : 'top') : stepFace(s);
    if (Math.abs(r[value]! - level.z) > Z_TOL) continue;
    let f: Paths64;
    try {
      f = footprint(doc, s.profiles, loops);
    } catch {
      continue;
    }
    if (area(intersect(f, here, FillRule.NonZero)) > 0) return { kind: 'value', stepId: s.id, value };
  }
  return { kind: 'height', z: level.z };
}
