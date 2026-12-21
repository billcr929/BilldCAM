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

export interface BilldDocument {
  /** File format version, bumped when the .billd layout changes. */
  readonly version: 1;
  readonly units: Units;
  /** Top of the list first, as shown in the Layers panel. */
  readonly layers: readonly Layer[];
  readonly activeLayerId: string;
  readonly sketch: Sketch;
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
