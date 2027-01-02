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

/**
 * Equations typed into number boxes, by box. The number each one works out to
 * is kept in the box's own field, so everything that builds or cuts reads plain
 * numbers; core/formulas.ts brings those numbers up to date.
 */
export type Exprs = Readonly<Record<string, string>>;

/** A value the user named, for use in any number box. */
export interface Variable {
  readonly id: string;
  /** No spaces, and unlike any other name whatever the capitals. */
  readonly name: string;
  readonly kind: 'length' | 'number';
  /** mm for a length. */
  readonly value: number;
  /** Set when it is worked out from other variables. */
  readonly expr?: string;
}

/**
 * Where a pattern's copies go. Counts include the original. `grid`: columns
 * along `angle` (degrees), rows square to them; spacing is from one shape to
 * the same spot on the next, and may be negative. `circle`: spread over
 * `sweep` degrees about x, y (counter-clockwise when positive).
 */
export type PatternLayout =
  | { readonly kind: 'grid'; readonly cols: number; /** mm */ readonly dx: number; readonly rows: number; readonly dy: number; readonly angle: number }
  | {
      readonly kind: 'circle';
      readonly count: number;
      /** mm; kept on the point named by `pointId` when there is one. */
      readonly x: number;
      readonly y: number;
      readonly pointId?: string;
      readonly sweep: number;
      /** Copies turn as they go around; otherwise they stay upright. */
      readonly turn: boolean;
    };

/** Shapes repeated in rows and columns or around a centre; see core/patterns.ts. */
export interface Pattern {
  readonly id: string;
  readonly name: string;
  /** The original curves. */
  readonly sources: readonly string[];
  /** Earlier patterns repeated whole, along with their originals in `sources`. */
  readonly of: readonly string[];
  readonly layout: PatternLayout;
  /** Steps and toolpaths on the original also cover the copies. */
  readonly cuts: boolean;
  /** Places left empty. */
  readonly skip: readonly string[];
  /** Equations behind the numbers in `layout`, by the same names. */
  readonly exprs?: Exprs;
}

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
  /** Equations behind `d` (distance), `startZ`, `toZ` and `wallAngle`; see core/formulas.ts. */
  readonly exprs?: Exprs;
  /** Cuts and carves only: made from underneath, going up from the bottom face. Absent: from above. */
  readonly side?: 'bottom';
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
  /** The equation its value comes from: `wall * 2`. */
  readonly expr?: string;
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
  /** The equation its size comes from, worth what is typed: the radius, or a bone's bit diameter. */
  readonly expr?: string;
  /** T-bones only: which of the corner's two sides is cut into. Left out: the longer. */
  readonly into?: 'long' | 'short';
  /** Corner point ids. */
  readonly points: readonly string[];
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
  | { readonly kind: 'shape'; readonly key: string; readonly margin: number }
  /** An inlay's plug: sized from the inlay's art and bits plus `margin` all round, and placed beside the other stock. */
  | { readonly kind: 'inlay'; readonly margin: number }
  | SideSize;

/**
 * Stock for a part stood up with one of its sides on top, to cut that side.
 * The user picks the side (a straight edge of the part) and the margin; where
 * it stands is x, y. The rest is worked out from the part after every command
 * (followSides.ts), so the setup changes with the part.
 */
export interface SideSize {
  readonly kind: 'side';
  /** The line on the part's outline that the side stands on. */
  readonly edge: string;
  /** The side runs along Y instead of X. */
  readonly turned: boolean;
  readonly margin: number;
  /** Front left corner of the stock, mm. */
  readonly x: number;
  readonly y: number;
  /** The part as it stands, mm: along X, along Y, and up. All 0 when the side can't be found. */
  readonly w: number;
  readonly l: number;
  readonly h: number;
  /** The sketch curves that show it. They follow the part and can't be edited. */
  readonly curves: readonly string[];
}

/**
 * Where X0 Y0 is. `anchor` is a corner, edge middle or centre of the stock
 * (fx, fy are 0, 0.5 or 1 from the left / front) and stays there when the stock
 * changes size. `point` is a sketch point and follows it. `xy` is a fixed spot.
 */
export type XYZero =
  | { readonly kind: 'anchor'; readonly fx: 0 | 0.5 | 1; readonly fy: 0 | 0.5 | 1 }
  | { readonly kind: 'point'; readonly pointId: string }
  | { readonly kind: 'xy'; readonly x: number; readonly y: number };

/** A face of the board. Shapes on either one are drawn as seen from above. */
export type Side = 'top' | 'bottom';

/**
 * Two dowels that hold the board in place after it is turned over. They stand
 * on the line it is turned about, so their holes land on themselves.
 */
export interface Pins {
  /** mm */
  readonly diameter: number;
  /** mm from the front (or left) edge to the first pin's centre. */
  readonly near: number;
  /**
   * mm from the back (or right) edge to the second pin's centre. Unlike `near`,
   * a board turned the wrong way doesn't fit the pins.
   */
  readonly far: number;
  /** mm the holes go into the table. */
  readonly into: number;
}

/** The board is cut on one face, turned over, and cut on the other. */
export interface TwoSided {
  /** How it is turned: like a page (left edge goes right), or front edge to the back. */
  readonly turn: 'leftRight' | 'frontBack';
  readonly first: Side;
  /**
   * With pins, the machine's X/Y zero stays where it is. Without, zero is set
   * again on the same corner (or point) of the board.
   */
  readonly pins?: Pins;
}

/** Where the bit goes once a program is done, clear of the work. */
export interface EndAt {
  /** mm from X/Y zero, as set on the machine for the face being cut. */
  readonly x: number;
  readonly y: number;
  /** mm above the stock top. The bit lifts to this before it goes across; never lower than safe Z. */
  readonly z: number;
}

/**
 * The job is longer than the machine: cut one length of the board, slide it
 * along, cut the next. Zero stays put on the table each time (see cam/tiles.ts).
 */
export interface Tiling {
  /** The way the board slides. */
  readonly axis: 'x' | 'y';
  /** How far the machine can move that way, mm. */
  readonly reach: number;
  /** Dowels that line the board up after each slide. Absent: it is slid by measure. */
  readonly pins?: TilePins;
}

export interface TilePins {
  /** mm */
  readonly diameter: number;
  /** mm from the end of the board cut first to the first pair of pins. */
  readonly end: number;
  /** mm from the front (or left) edge to the first pin's centre, and from the back (or right) edge to the second's. */
  readonly near: number;
  readonly far: number;
  /** mm the holes go into the table. */
  readonly into: number;
}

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
  /** Equations behind `margin`, `width`, `length`, `x`, `y`, `thickness`, `safeZ`, `endX`, `endY` and `endZ`. */
  readonly exprs?: Exprs;
  /** Absent: the bit stops at safe Z above its last cut. */
  readonly endAt?: EndAt;
  /** Absent: everything is cut from the top. */
  readonly twoSided?: TwoSided;
  /** Absent: the whole job is cut without moving the board. */
  readonly tiling?: Tiling;
}

/** What a toolpath does. */
export type OpKind = 'pocket' | 'vcarve' | 'profileOutside' | 'profileInside' | ReliefOp;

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
  /** Feed rate for the finish passes, mm/min; unset: the toolpath's. */
  readonly feed?: number;
  /** Run the last pass once more at the same size (a spring pass). */
  readonly repeat?: boolean;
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
  /** The face it cuts, in a two-sided job. Absent: the top. */
  readonly side?: 'bottom';
  /** Closed sketch shapes picked by hand (loop keys); absent when it cuts a feature. */
  readonly shapes?: readonly string[];
  /** mm below the face it cuts (the stock top, or the bottom turned up) where cutting starts. Unset: the feature's top, or the stock top. */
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
  /**
   * Material to leave on the walls and floor, mm. Negative cuts past the line
   * or below the cut depth (into the spoilboard on a through cut).
   */
  readonly leaveSides?: number;
  readonly leaveBottom?: number;
  /** Multiple depths turned off: the whole depth in one pass. */
  readonly singleDepth?: boolean;
  /** Rest machining: the diameter of the bigger bit it cleans up after, mm (its own setting, whatever that bit's toolpath does). */
  readonly restFrom?: number;
  /** Tab length along the cut and height up from its bottom, mm; the material's when unset. */
  readonly tabWidth?: number;
  readonly tabHeight?: number;
  /** Tabs at these picked points (each goes on the nearest spot of the cut) instead of evenly spaced. Model mm. */
  readonly tabPoints?: readonly { readonly x: number; readonly y: number }[];
  /** Bill (1-2): the bit slopes onto and off each tab, straight or rounded, instead of lifting. Square when unset. */
  readonly tabShape?: 'angled' | 'domed';
  /** 3D toolpaths only. */
  readonly carve?: ReliefCut;
  /** Go straight down into the material instead of ramping. */
  readonly plungeStraight?: boolean;
  /** Bill (12-28): all passes the same depth. Unset: the pass depth typed each time, with a smaller last pass. */
  readonly evenPasses?: boolean;
  /** Steepest ramp, degrees. Unset: each pass ramps down over a whole lap. */
  readonly rampAngle?: number;
  /**
   * The id of the V-carve whose flat floor this end mill toolpath clears. Its
   * shapes and depths are the V-carve's; only the bit and how it cuts are its own.
   */
  readonly clears?: string;
  /**
   * Rest machining: the id of the pocket toolpath this one follows with a
   * smaller bit. Shapes, depths and material to leave are that pocket's. What
   * is left to cut is worked out from everything cut before it, not only that.
   */
  readonly rest?: string;
  /** Equations behind the other number boxes (keys in core/formulas.ts). Worked out when it is planned, as they can use the model's values. */
  readonly exprs?: Exprs;
  /**
   * The inlay it cuts one half of: the pocket, or on the plug's stock the
   * plug. Its shape and depths are the inlay's, so it has none of its own.
   */
  readonly inlay?: string;
}

/**
 * An inlay: shapes set into the work, and the plug that fills them. This is
 * all that is stored. The pocket, the plug's mirrored art, its stock's size
 * and both sets of toolpaths are worked out from it every time, so the two
 * halves always match the drawing and each other.
 */
export interface Inlay {
  readonly id: string;
  readonly name: string;
  /** `v` is V-carved with sloped walls; `straight` is cut with an end mill. */
  readonly kind: 'v' | 'straight';
  /** Closed sketch shapes (loop keys); shapes inside others alternate. */
  readonly shapes: readonly string[];
  /** All lengths mm. */
  readonly pocketDepth: number;
  /** V only: space left under the plug for glue. */
  readonly glueGap: number;
  /** V only: space left between the two boards, where the plug is sawn off. */
  readonly sawGap: number;
  /** Straight only: gap left all round. */
  readonly clearance: number;
}

/**
 * Sheets the parts were nested onto. They stand in a row to the right of the
 * first, `pitch` apart. The stock is the first sheet; toolpaths, simulation
 * and G-code are worked out for the `active` one.
 */
export interface Sheets {
  readonly count: number;
  /** mm from the left edge of one sheet to the left edge of the next. */
  readonly pitch: number;
  /** 0 for the first sheet. */
  readonly active: number;
  /** The first sheet, mm. Once there is stock, the stock's own size is used. */
  readonly box: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
}

/** What a board has of its own: its stock, the sheets nested on it, and its toolpaths. */
export interface BoardSetup {
  readonly stock: Stock;
  readonly sheets?: Sheets;
  readonly toolpaths: readonly Toolpath[];
}

/** One stock setup of a job that has several, laid out on the canvas like an artboard. */
export interface Board {
  readonly id: string;
  readonly name: string;
  /** Null for the board that is open: its setup is the document's own `stock`, `sheets` and `toolpaths`. */
  readonly setup: BoardSetup | null;
  /** Set on the stock an inlay's plug is cut from: the inlay's id. */
  readonly inlay?: string;
}

/** What some text says and how it looks: everything the text panel sets. */
export interface TextSpec {
  readonly text: string;
  readonly font: { readonly family: string; readonly style: string };
  /** Height of the capital letters, mm. */
  readonly height: number;
  /** How lines of different lengths line up. */
  readonly align: 'left' | 'center' | 'right';
  /** Extra space between letters, mm. */
  readonly letterSpacing: number;
  /** Distance between lines, as a multiple of the font's own. */
  readonly lineSpacing: number;
  /** Where the anchor point of the text's box sits, mm, and which point that is (0 to 1 across and up). */
  readonly at: { readonly x: number; readonly y: number };
  readonly anchor: { readonly fx: number; readonly fy: number };
  /** Degrees counter-clockwise about `at`. */
  readonly angle: number;
}

/**
 * Text that can still be edited. Its letters are ordinary sketch curves, so
 * everything that works on shapes works on text; this remembers the wording
 * they came from. Changing the letters one by one turns it into plain shapes.
 */
export interface TextItem extends TextSpec {
  readonly id: string;
  /** Its curves, letter by letter. */
  readonly curves: readonly string[];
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
  readonly variables: readonly Variable[];
  /** In the order they were made; a pattern can repeat earlier ones. */
  readonly patterns: readonly Pattern[];
  /** Dimensions and constraints on the sketch, by id. */
  readonly constraints: Readonly<Record<string, Constraint>>;
  readonly fillets: readonly Fillet[];
  readonly texts: readonly TextItem[];
  /** The feature list, in build order. */
  readonly steps: readonly BuildStep[];
  /** Set up by the user from the CAM panel; there is never a default. */
  readonly stock: Stock | null;
  /** Set by nesting; absent until then. */
  readonly sheets?: Sheets;
  /** Accepted toolpaths, in cutting order. */
  readonly toolpaths: readonly Toolpath[];
  /** Absent while the job has just the one stock; else exactly one of them is open. */
  readonly boards?: readonly Board[];
  /** Absent while there are none. Each has one plug among `boards`. */
  readonly inlays?: readonly Inlay[];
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
    variables: [],
    patterns: [],
    constraints: {},
    fillets: [],
    texts: [],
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
