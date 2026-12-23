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

/**
 * Kinds of bit; src/core/bits.ts says what each one is and what can cut with it.
 * `taperball` is a tapered ball nose, `flatv` a V-bit with a flat tip.
 */
export type ToolType = 'flat' | 'bullnose' | 'ball' | 'taperball' | 'vbit' | 'flatv' | 'roundover' | 'drill' | 'custom';

/** A point on a custom bit's edge: its height above the tip and the diameter there, mm. */
export interface ShapePoint {
  readonly h: number;
  readonly d: number;
}

/** A cutter in the bit library. */
export interface Tool {
  readonly id: string;
  readonly name: string;
  readonly type: ToolType;
  /** The widest the bit cuts, mm. */
  readonly diameter: number;
  /** V-bits: the included angle. Drills: the point angle. Degrees. */
  readonly angle?: number;
  /** mm. Tapered ball nose: the ball's diameter. Flat-tip V-bit: the flat's width. Round-over: the diameter below the curve. */
  readonly tip?: number;
  /** Tapered ball nose: how far each side leans out, degrees. */
  readonly taper?: number;
  /** mm. Bull nose: the corner radius. Round-over: the radius it cuts. */
  readonly radius?: number;
  /** Custom shapes: the edge from the tip up. */
  readonly shape?: readonly ShapePoint[];
  readonly flutes: number;
  /** The number used in tool-change G-code (T1, T2 …). */
  readonly number: number;
  /**
   * mm. How the bit sits in the machine: how far up it cuts, how thick its
   * shank is, how far it sticks out, and how wide the collet nut is. Only what
   * the user measured; 3D toolpaths ask for them so nothing but the cutting
   * edge can reach the wood.
   */
  readonly cutLength?: number;
  readonly shank?: number;
  readonly stickOut?: number;
  readonly nut?: number;
  /** The user's own notes: maker, part number, what it is good for. */
  readonly notes?: string;
  /** The bit's starting values: used in any material the user hasn't entered numbers for. */
  readonly start?: CutNumbers;
}

/**
 * How hard to push a bit. A number that isn't set anywhere (toolpath, material
 * or the bit's starting values) stops G-code from being saved.
 */
export interface CutNumbers {
  readonly rpm?: number;
  /** mm/min */
  readonly feed?: number;
  /** mm/min */
  readonly plunge?: number;
  /** mm per pass */
  readonly stepdown?: number;
  /** Fraction of the tool diameter, 0.05 to 0.9. */
  readonly stepover?: number;
}

/** The user's numbers for one tool in one material. BilldCAM ships none of these. */
export interface ToolCut extends CutNumbers {
  readonly toolId: string;
}

/**
 * A material entry: which bits to use and how hard to push each one.
 * The job keeps its own copy, so it cuts the same after the database changes.
 */
export interface Material {
  readonly id: string;
  readonly name: string;
  readonly pocketTool: string;
  readonly profileTool: string;
  readonly tools: readonly Tool[];
  readonly cuts: readonly ToolCut[];
  /** mm, length of material each tab leaves along the cut. */
  readonly tabWidth: number;
  /** mm, how tall each tab is. */
  readonly tabHeight: number;
}

/**
 * The size of the stock from above. `box` is a rectangle drawn or typed;
 * `shape` is the box around a closed sketch shape, grown by `margin` on every
 * side, and follows that shape when the sketch changes.
 */
export type StockSize =
  | { readonly kind: 'box'; readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number }
  | { readonly kind: 'shape'; readonly key: string; readonly margin: number };

/**
 * Where X0 Y0 is. `anchor` is a corner, edge middle or centre of the stock
 * (fx, fy are 0, 0.5 or 1 from the left / front) and stays there when the stock
 * changes size. `point` is a sketch point and follows it. `xy` is a fixed spot.
 */
export type XYZero =
  | { readonly kind: 'anchor'; readonly fx: 0 | 0.5 | 1; readonly fy: 0 | 0.5 | 1 }
  | { readonly kind: 'point'; readonly pointId: string }
  | { readonly kind: 'xy'; readonly x: number; readonly y: number };

export interface Stock {
  readonly size: StockSize;
  /** `model` is the height of the tallest part of the model. */
  readonly thickness: { readonly kind: 'model' } | { readonly kind: 'custom'; /** mm */ readonly t: number };
  /** When the stock is thicker than the model: model flush with its top or its bottom. */
  readonly modelAt: 'top' | 'bottom';
  readonly zZero: 'top' | 'bottom';
  readonly xyZero: XYZero;
  /** mm above the stock top that rapid moves travel at. */
  readonly safeZ: number;
  readonly material: Material;
}

/** What a toolpath does. */
export type OpKind = 'pocket' | 'profileOutside' | 'profileInside' | ReliefOp;

/** Toolpaths that carve a 3D model: clear most of the wood away, then follow its surface. */
export type ReliefOp = 'relief3dRough' | 'relief3dFinish';

/** What a 3D toolpath needs besides its bit and cutting numbers. */
export interface ReliefCut {
  /** The 3D model it carves (Relief.id). */
  readonly relief: string;
  /** Carve just past the model's outline, or the whole box around it. */
  readonly area: 'outline' | 'box';
  /** mm of wood roughing leaves all over the model for the finish. */
  readonly leave?: number;
  /** Finish: which way the lines run, degrees counter-clockwise from X. */
  readonly angle?: number;
  /** Finish: go over it again with lines the other way. */
  readonly cross?: boolean;
}

/** A last pass on the floor of a pocket with a closer stepover. */
export interface BottomFinish {
  /** Floor passes, sharing `leave` between them (extra passes at the floor when it is 0). */
  readonly passes: number;
  /** Fraction of the bit diameter; unset until the user enters it. */
  readonly stepover?: number;
  /** mm the roughing passes leave on the floor for it. */
  readonly leave: number;
}

/** Last passes along the walls, each taking `step` off. */
export interface SideFinish {
  readonly passes: number;
  /** mm each pass takes off the wall; unset until the user enters it. */
  readonly step?: number;
  /** mm the finish passes step down; unset: the toolpath's pass depth. */
  readonly depth?: number;
  /** Run the finish passes the other way (climb ⇄ conventional). */
  readonly reverse: boolean;
}

/**
 * A toolpath. Either it cuts a feature smart CAM found in the model (by
 * `key`), so its shape and depth follow the model, or it cuts shapes the user
 * picked (`shapes`). Cutting numbers left unset follow the bit's numbers for
 * the stock's material.
 */
export interface Toolpath {
  readonly id: string;
  /** The feature it cuts (see cam/recognize.ts); for picked shapes, the toolpath's own id. */
  readonly key: string;
  readonly name: string;
  readonly op: OpKind;
  readonly toolId: string;
  readonly rpm?: number;
  readonly feed?: number;
  readonly plunge?: number;
  readonly stepdown?: number;
  readonly stepover?: number;
  readonly direction: 'climb' | 'conventional';
  /** Profiles only; 0 for no tabs. */
  readonly tabs: number;
  readonly enabled: boolean;
  /** Closed sketch shapes picked by hand (loop keys); absent when it cuts a feature. */
  readonly shapes?: readonly string[];
  /** mm below the stock top where cutting starts. Unset: the feature's top, or the stock top. */
  readonly startDepth?: number;
  /** mm it cuts down from the start. Unset: down to the feature's floor (picked shapes need it). */
  readonly cutDepth?: number;
  /** Equations (see core/expr.ts) that replace startDepth / cutDepth and follow the model. */
  readonly startDepthExpr?: string;
  readonly cutDepthExpr?: string;
  /** Units plain numbers in each equation were typed in, so switching the job's units doesn't change them. */
  readonly startDepthUnits?: Units;
  readonly cutDepthUnits?: Units;
  readonly bottomFinish?: BottomFinish;
  readonly sideFinish?: SideFinish;
  /** 3D toolpaths only. */
  readonly carve?: ReliefCut;
  /** Go straight down into the material instead of ramping. */
  readonly plungeStraight?: boolean;
  /** Steepest ramp, degrees. Unset: each pass ramps down over a whole lap. */
  readonly rampAngle?: number;
}

/** Which side of an imported model faces up. */
export type ReliefUp = 'z' | '-z' | 'x' | '-x' | 'y' | '-y';

/** A 3D model brought in from an STL file, and where it sits on the stock. */
export interface Relief {
  readonly id: string;
  readonly name: string;
  /** Its triangles as text (see cam/relief/stl.ts), in mm, with the middle of its box at 0, 0, 0. */
  readonly mesh: { readonly verts: string; readonly tris: string };
  readonly triangles: number;
  /** mm: the size of the mesh as stored, along its own x, y and z. */
  readonly natural: readonly [number, number, number];
  readonly up: ReliefUp;
  /** mm, more than 0: width, length and height as it lies on the stock, before `angle` turns it. */
  readonly size: readonly [number, number, number];
  /** Degrees counter-clockwise, seen from above. */
  readonly angle: number;
  /** Where the middle of its box sits, mm. */
  readonly x: number;
  readonly y: number;
  /** mm from the stock top down to the model's highest point. */
  readonly depth: number;
  readonly visible: boolean;
}

export interface BilldDocument {
  /** File format version, bumped when the .billd layout changes. */
  readonly version: 1;
  readonly units: Units;
  /** Top of the list first, as shown in the Layers panel. */
  readonly layers: readonly Layer[];
  readonly activeLayerId: string;
  readonly sketch: Sketch;
  /** The feature list, in build order. */
  readonly steps: readonly BuildStep[];
  /** Set up by the user from the CAM panel; there is never a default. */
  readonly stock: Stock | null;
  /** Accepted toolpaths, in cutting order. */
  readonly toolpaths: readonly Toolpath[];
  /** 3D models; absent until one is imported. */
  readonly reliefs?: readonly Relief[];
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
    steps: [],
    stock: null,
    toolpaths: [],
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
