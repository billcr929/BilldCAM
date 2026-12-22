// The BilldCAM document: the single source of truth.
//
// Rule (approved by Bill): there is one model. The 2D and 3D views only
// draw it and send commands (see commands.ts). No view keeps its own copy
// of anything that belongs in the job file.

import type { Units } from './units';

export interface Layer {
  readonly id: string;
  readonly name: string;
  /** CSS hex colour, e.g. #1E2124 */
  readonly color: string;
  readonly visible: boolean;
  readonly locked: boolean;
}

/** A point in the sketch. Curves that meet share the same point. */
export interface SketchPoint {
  readonly id: string;
  /** mm */
  readonly x: number;
  readonly y: number;
}

interface CurveBase {
  readonly id: string;
  readonly layerId: string;
}

export interface LineCurve extends CurveBase {
  readonly kind: 'line';
  readonly a: string;
  readonly b: string;
}

/** Runs counter-clockwise from start to end. Radius is the centre-to-start distance. */
export interface ArcCurve extends CurveBase {
  readonly kind: 'arc';
  readonly center: string;
  readonly start: string;
  readonly end: string;
}

export interface CircleCurve extends CurveBase {
  readonly kind: 'circle';
  readonly center: string;
  /** mm */
  readonly r: number;
}

/** Cubic Bézier from a to b, shaped by two control points (handles). */
export interface BezierCurve extends CurveBase {
  readonly kind: 'bezier';
  readonly a: string;
  readonly c1: string;
  readonly c2: string;
  readonly b: string;
}

export type SketchCurve = LineCurve | ArcCurve | CircleCurve | BezierCurve;

/** All drawn geometry. Stored by id; the order of `curves` is drawing order. */
export interface Sketch {
  readonly points: Readonly<Record<string, SketchPoint>>;
  readonly curves: Readonly<Record<string, SketchCurve>>;
}

/** What a build step does: add material upward, or take it away downward. */
export type StepKind = 'extrude' | 'cut' | 'carve';

/**
 * What a step was built on. `shape` is a closed outline with everything inside it;
 * `area` is the space between lines: an outline minus the outlines picked as its holes.
 * Both are named by their loop keys (sorted curve ids), so editing the sketch moves them,
 * and a loop that no longer exists turns the step red instead of picking something else.
 */
export type Profile =
  | { readonly kind: 'shape'; readonly key: string }
  | { readonly kind: 'area'; readonly key: string; readonly holes: readonly string[] };

/** A height: a typed number, or a value another step holds. */
export type Level =
  | { readonly kind: 'height'; /** mm above the sketch */ readonly z: number }
  | { readonly kind: 'value'; readonly stepId: string; readonly value: 'top' | 'bottom' };

/** Where a step starts. `top` is the top of whatever material is under the picked areas. */
export type StartFrom = { readonly kind: 'sketch' } | { readonly kind: 'top' } | Level;

/** How far a step goes: a distance, up (or down) to a height, or all the way through. */
export type Go =
  | { readonly kind: 'distance'; /** mm, more than 0 */ readonly d: number }
  | { readonly kind: 'upTo'; readonly level: Level }
  | { readonly kind: 'through' };

/** One entry in the feature list: "start from X, go Y" on some picked areas. */
export interface BuildStep {
  readonly id: string;
  readonly name: string;
  /** True until the user renames it, so a pocket turned into a cutout is renamed to match. */
  readonly autoName: boolean;
  readonly kind: StepKind;
  readonly profiles: readonly Profile[];
  readonly start: StartFrom;
  readonly go: Go;
  /**
   * Carves only: how far the walls lean in from upright, in degrees, as a V-bit
   * cuts them (30° for a 60° bit). 0 gives upright walls. The floor is flat
   * where the area is wide enough to reach it.
   */
  readonly wallAngle?: number;
  readonly enabled: boolean;
}

/** Geometry every sketch has: X0 Y0 and the two axes. Constraints can refer to them. */
export const ORIGIN = 'origin';
export const X_AXIS = 'xAxis';
export const Y_AXIS = 'yAxis';

/** Rules about shape and position. */
export type GeometricKind =
  | 'coincident'
  | 'pointOn'
  | 'midpoint'
  | 'horizontal'
  | 'vertical'
  | 'parallel'
  | 'perpendicular'
  | 'collinear'
  | 'equal'
  | 'tangent'
  | 'concentric'
  | 'symmetric'
  | 'fix';

/** Sizes with a number. */
export type DimensionKind = 'distance' | 'distanceX' | 'distanceY' | 'radius' | 'diameter' | 'angle';

export interface GeometricConstraint {
  readonly id: string;
  readonly kind: GeometricKind;
  /** Point and curve ids (or the origin and axes), in the order constraints.ts puts them. */
  readonly refs: readonly string[];
}

export interface Dimension {
  readonly id: string;
  readonly kind: DimensionKind;
  readonly refs: readonly string[];
  /** mm, or degrees for an angle. Null for a reference dimension: it shows the size and never sets it. */
  readonly value: number | null;
  /** Angles only: measure from a line's `b` end instead of its `a` end, for each of the two lines. */
  readonly flip?: readonly [boolean, boolean];
  /** Where its number is shown, mm from the middle of what it measures (a circle's centre, an angle's corner). */
  readonly label?: readonly [number, number];
}

export type Constraint = GeometricConstraint | Dimension;

/**
 * How a corner is finished. Dog bones and T-bones clear an inside corner so a
 * square part fits into it: a dog bone goes out through the corner, a T-bone
 * into one of the two sides.
 */
export type CornerKind = 'fillet' | 'chamfer' | 'dogbone' | 'tbone';

/**
 * One size on many corners. The sketch keeps its sharp corners, so dimensions
 * still measure to them; the finished outline is worked out in fillets.ts.
 */
export interface Fillet {
  readonly id: string;
  readonly kind: CornerKind;
  /** mm: the radius, or how far a chamfer runs along each side. For a dog bone or T-bone, the bit's radius. */
  readonly size: number;
  /** T-bones only: which of the corner's two sides is cut into. Left out: the longer. */
  readonly into?: 'long' | 'short';
  /** Corner point ids. */
  readonly points: readonly string[];
}

export interface BilldDocument {
  /** File format version, bumped when the .billd layout changes. */
  readonly version: 1;
  readonly units: Units;
  /** Top of the list first, as shown in the Layers panel. */
  readonly layers: readonly Layer[];
  readonly activeLayerId: string;
  readonly sketch: Sketch;
  /** Dimensions and constraints on the sketch, by id. */
  readonly constraints: Readonly<Record<string, Constraint>>;
  readonly fillets: readonly Fillet[];
  /** The feature list, in build order. */
  readonly steps: readonly BuildStep[];
  /** Next number used to make ids, so commands stay repeatable. */
  readonly nextId: number;
}

export const LAYER_COLORS = [
  '#1E2124',
  '#177274',
  '#B4532A',
  '#3B5BA9',
  '#7A4FA0',
  '#4F7A28',
  '#A0306B',
  '#8A929C',
] as const;

/** A new, blank job: one layer, inches, nothing drawn, no stock. */
export function createDocument(units: Units = 'in'): BilldDocument {
  return {
    version: 1,
    units,
    layers: [{ id: 'L1', name: 'Layer 1', color: LAYER_COLORS[0], visible: true, locked: false }],
    activeLayerId: 'L1',
    sketch: { points: {}, curves: {} },
    constraints: {},
    fillets: [],
    steps: [],
    nextId: 2,
  };
}

export function findLayer(doc: BilldDocument, id: string): Layer | undefined {
  return doc.layers.find((l) => l.id === id);
}

/** Ids of the points a curve uses. */
export function curvePointIds(c: SketchCurve): string[] {
  switch (c.kind) {
    case 'line':
      return [c.a, c.b];
    case 'arc':
      return [c.center, c.start, c.end];
    case 'circle':
      return [c.center];
    case 'bezier':
      return [c.a, c.c1, c.c2, c.b];
  }
}

/** The two ends of a curve, where it can join others. Circles have none. */
export function curveEnds(c: SketchCurve): [string, string] | null {
  switch (c.kind) {
    case 'line':
    case 'bezier':
      return [c.a, c.b];
    case 'arc':
      return [c.start, c.end];
    case 'circle':
      return null;
  }
}
