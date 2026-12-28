// Smart CAM, part 2: turn what recognize.ts found into toolpaths. Accepted
// toolpaths keep their settings; features with no toolpath yet come back as
// proposals waiting for OK. Nothing here is stored: it is worked out from the
// document every time, so it never drifts from the model.

import type { BilldDocument, BuildStep, Material, Side, Tool, ToolCut, Toolpath } from '../core/model';
import { wrongBit } from '../core/bits';
import type { ToolpathSpec } from '../core/camCommands';
import { bitFor, clearingFor, cuttingOrder, isReliefOp, leaderOf, leads } from '../core/camCommands';
import { FillRule, xor, type Paths64 } from 'clipper2-ts';
import { evalLength, plainName, type Named, type NameLookup } from '../core/expr';
import { resolveToolpath } from '../core/formulas';
import { variableLookup } from '../core/variables';
import { loopTable } from '../core/areas';
import { activeBoard, openBoard } from '../core/boardCommands';
import { stepPaths, type BuiltModel } from '../core/solid';
import { MIN_AREA, SCALE, areaMm2, centre, meet, minus, offset, pieces, rectPaths, sweptByLoops, unite } from './clip';
import { RAPID_SPEED } from './gcode';
import { APPROACH, MoveList, moveSeconds, passDepths, type Move, type Pt } from './moves';
import { pocket, type CutParams } from './pocket';
import { restPocket, sweptFloor, type EarlierCut } from './rest';
import { distanceTo, PICK_REACH, profile, profileLoops, type TabPlan, type Tabs } from './profile';
import { OPS_FOR, camModel, featureFor, recognize, uncutSteps, type CamFeature } from './recognize';
import { boardSpans, boardUnder, boxesOverlap, modelOnBoard } from './boards';
import { modelOnSheet, piecesOn, shapesRegion } from './sheets';
import { floorStep } from './inlay';
import { plugBoard, workBoard } from '../core/inlayCommands';
import { inlayTarget, plugOnce, moved, type InlayHalf } from './inlayPlan';
import { resolveStock, type StockBox } from './stock';
import { vcarve, wallSlope, type VCarveJob, type VCarveResult } from './vcarve';
import { discs, otherSide, pinCentres, sideBoxes, turnModel, turnMoves, turnOf, turnPaths, turnXY, type Turn } from './turn';
import { twoSidedFeatures } from './sides';
import { looseParts, type Finished, type TabStrip } from './tabs';
import { reliefBox } from './relief/place';
import { PENDING, carveNow, planCarving, type Carver } from './relief/plan';

/** Settings a toolpath actually cuts with: its own, or the material's for the bit. */
export interface ResolvedCut {
  readonly rpm: number;
  readonly feed: number;
  readonly plunge: number;
  readonly stepdown: number;
  readonly stepover: number;
}

export interface PlannedRow {
  /** Null when the feature it was tied to is gone. */
  readonly feature: CamFeature | null;
  /** Null for a proposal not yet accepted. */
  readonly toolpath: Toolpath | null;
  /** Its settings, with equations worked out. */
  readonly spec: ToolpathSpec;
  readonly tool: Tool | null;
  readonly cut: ResolvedCut | null;
  /** In a two-sided job, with the board as it lies when this face is cut (see turn.ts). */
  readonly moves: readonly Move[];
  readonly error: string | null;
  /** Something to look at that doesn't stop it from cutting. */
  readonly warning?: string;
  /** How much wood may stand above its start that nothing before it cuts, mm. For the safety checker only. */
  readonly woodAbove?: number;
  /** How far below the stock it was asked to cut (into the spoilboard), mm. */
  readonly into?: number;
  /** The area it cuts, or cuts round. Clipper units. */
  readonly region?: Paths64;
  /** A 3D toolpath still being worked out in the background. */
  readonly pending?: boolean;
  /** Estimated cutting time. */
  readonly seconds: number;
  /** Goes all the way through the stock, so tabs make sense. */
  readonly through: boolean;
  /** How deep it cuts, mm; null when that can't be worked out. */
  readonly depth: number | null;
  /** Nested jobs: it has nothing to cut on the active sheet, only on others. */
  readonly elsewhere?: boolean;
  /** The face it cuts. */
  readonly side: Side;
  /** Clearing for an inlay with no floor wide enough for its bit (the V-bit does it all), or rest machining with nothing left to cut. */
  readonly nothing?: boolean;
}

/** What a two-sided job adds to the plan. */
export interface TwoSidedPlan {
  readonly first: Side;
  readonly turn: Turn;
  /** The stock as it lies when each face is cut, with the machine's zero, in that face's own coordinates. */
  readonly boxes: Readonly<Record<Side, StockBox>>;
  readonly pins: readonly { readonly x: number; readonly y: number }[];
  /** Longest pin the bit won't reach while the second face is cut, mm; null without pins. */
  readonly pinLength: number | null;
}

export interface CamPlan {
  readonly stock: StockBox | string;
  readonly features: readonly CamFeature[];
  /** Accepted toolpaths, in cutting order. */
  readonly rows: readonly PlannedRow[];
  /** Features with no toolpath yet. */
  readonly proposals: readonly PlannedRow[];
  /** Steps this stage can't cut (carves), and cuts from the bottom while the stock is set to one side. */
  readonly uncut: readonly BuildStep[];
  /** Named values for equations (see camValues). */
  readonly values: NameLookup;
  /** Null when everything is cut from the top. */
  readonly two: TwoSidedPlan | null;
}

/** The stock as it lies when a face is cut. */
export function boxOf(plan: CamPlan, side: Side): StockBox | string {
  return typeof plan.stock === 'string' ? plan.stock : (plan.two?.boxes[side] ?? plan.stock);
}

function perimeters(f: CamFeature): number[] {
  return f.region.map((path) => {
    let L = 0;
    for (let i = 0; i < path.length; i++) {
      const a = path[i]!;
      const b = path[(i + 1) % path.length]!;
      L += Math.hypot(b.x - a.x, b.y - a.y);
    }
    return L / SCALE;
  });
}

/**
 * Tabs a new through-cut starts with: about one every 80 mm, 2 to 8; none on
 * small holes. Several parts share one number: as many as the biggest wants
 * and the smallest has room for.
 */
export function defaultTabs(f: CamFeature, m: Material): number {
  if (!f.through) return 0;
  const all = f.kind === 'outline' ? perimeters(f) : perimeters(f).slice(0, 1);
  const want = (L: number) => (f.kind === 'hole' && L < 100 ? 0 : Math.min(8, Math.max(2, Math.round(L / 80))));
  if (all.length < 2) return want(all[0] ?? 0);
  const span = m.tabWidth + (m.tools.find((t) => t.id === m.profileTool)?.diameter ?? 0);
  return Math.min(want(Math.max(...all)), Math.max(2, Math.floor(Math.min(...all) / (2 * span))));
}

/** The bit for pin holes: one the pin's size, else the biggest that fits inside. */
function pinTool(f: CamFeature, m: Material): string {
  const width = Math.max(...f.region[0]!.map((p) => p.x)) - Math.min(...f.region[0]!.map((p) => p.x));
  const fits = m.tools.filter((t) => t.type === 'flat' && t.diameter <= width / SCALE + PIN_FIT);
  return fits.sort((a, b) => b.diameter - a.diameter)[0]?.id ?? m.pocketTool;
}

export function proposalFor(f: CamFeature, m: Material): ToolpathSpec {
  const op = OPS_FOR[f.kind][0]!;
  return {
    key: f.key,
    name: f.name,
    op,
    toolId: f.kind === 'pins' ? pinTool(f, m) : bitFor(op, m),
    direction: 'climb',
    tabs: op === 'pocket' ? 0 : defaultTabs(f, m),
    enabled: true,
    ...(f.side === 'bottom' ? { side: 'bottom' as const } : {}),
  };
}

/** A V-carve only steps over on a flat floor. */
export const needsStepover = (t: Pick<ToolpathSpec, 'op' | 'cutDepth' | 'cutDepthExpr' | 'inlay'>): boolean => t.op === 'pocket' || isReliefOp(t.op) || (t.op === 'vcarve' && (t.inlay !== undefined || t.cutDepth !== undefined || t.cutDepthExpr !== undefined));

/**
 * Limits no real job comes near. A job file can hold any number, and without
 * these one from somebody else can freeze the app or fill memory on opening.
 */
const FINEST = 0.02; // mm
const MOST_RPM = 200_000;
const MOST_FEED = 100_000; // mm/min

export function resolveCut(spec: ToolpathSpec, m: Material): { tool: Tool; cut: ResolvedCut } | string {
  const tool = m.tools.find((t) => t.id === spec.toolId);
  if (!tool) return 'Its bit is not in the material’s list';
  const wrong = wrongBit(spec.op, tool);
  if (wrong) return wrong;
  const base: ToolCut | undefined = m.cuts.find((c) => c.toolId === tool.id);
  const pick = (k: keyof ResolvedCut): number | undefined => spec[k] ?? base?.[k] ?? tool.start?.[k];
  const rpm = pick('rpm');
  const feed = pick('feed');
  const plunge = pick('plunge');
  const stepdown = pick('stepdown');
  const stepover = pick('stepover');
  // A number set nowhere stops the toolpath.
  const missing = [
    [rpm, 'spindle speed'],
    [feed, 'feed'],
    [plunge, 'plunge'],
    [stepdown, 'pass depth'],
    [stepover, 'stepover'],
  ]
    .filter(([v, name]) => v === undefined && (name !== 'stepover' || needsStepover(spec)))
    .map(([, name]) => name as string);
  if (missing.length) return `Enter ${missing.join(', ')} for ${tool.name}`;
  const sf = spec.sideFinish;
  if ([stepdown, sf?.step, sf?.depth].some((v) => v !== undefined && v < FINEST)) return 'Pass depth is too small';
  if (tool.diameter < FINEST) return `${tool.name}: the diameter is too small`;
  if (rpm! > MOST_RPM) return 'Spindle speed is too high';
  if (feed! > MOST_FEED || plunge! > MOST_FEED || (sf?.feed ?? 0) > MOST_FEED) return 'Feed is too high';
  return { tool, cut: { rpm: rpm!, feed: feed!, plunge: plunge!, stepdown: stepdown!, stepover: stepover ?? 0.4 } };
}

/** What one toolpath cuts: its area and the heights it runs between. */
interface Target {
  readonly region: Paths64;
  readonly top: number;
  /** Null for a V-carve with no flat depth: as deep as the shape needs. */
  readonly bottom: number | null;
  readonly through: boolean;
  /** Set when it cuts one half of an inlay. */
  readonly inlay?: InlayHalf;
}

/**
 * Named values equations can use: the user's variables, each step's depth, top and bottom
 * (Pocket1.depth, Pocket1.top; plain Pocket1 is its depth) and the stock's
 * thickness, top and bottom. Heights are above the sketch, mm.
 */
export function camValues(doc: BilldDocument, model: BuiltModel, stock: StockBox | null): NameLookup {
  const map = new Map<string, Named>();
  const variable = variableLookup(doc.variables);
  const plain = doc.steps.map((s) => plainName(s.name));
  doc.steps.forEach((_, i) => {
    const r = model.steps[i];
    if (!r || r.top === null || r.bottom === null) return;
    const n = plain[i]!;
    // Older jobs can have "Pocket1" and "Pocket 1": the name says neither, so nothing is guessed.
    if (plain.indexOf(n) !== plain.lastIndexOf(n)) return;
    const depth = Math.abs(r.top - r.bottom);
    map.set(n, depth);
    map.set(`${n}.depth`, depth);
    map.set(`${n}.top`, r.top);
    map.set(`${n}.bottom`, r.bottom);
  });
  if (stock) {
    map.set('stock.thickness', stock.top - stock.bottom);
    map.set('stock.top', stock.top);
    map.set('stock.bottom', stock.bottom);
  }
  return (name) => variable(name) ?? map.get(name);
}

/**
 * The area of picked shapes on the open board, or why it can't be cut. A
 * pattern can reach over several boards: its copies on the others are theirs
 * to cut, but a shape that was picked itself has to be here.
 */
function pickedRegion(doc: BilldDocument, keys: readonly string[]): Paths64 | string {
  const all = shapesRegion(doc, keys);
  if (!all) return 'A picked shape is gone from the sketch';
  if (!doc.boards) return all;
  if (!isHere(doc, shapesRegion(doc, keys, false) ?? [])) return 'A picked shape isn’t on this stock';
  return pieces(all).filter((p) => isHere(doc, p)).flat();
}

/** Does all of an area lie on the open board? */
function isHere(doc: BilldDocument, region: Paths64): boolean {
  if (!doc.boards) return true;
  const spans = boardSpans(doc);
  const open = activeBoard(doc)?.id;
  return pieces(region).every((p) => boardUnder(spans, p) === open);
}

/** The area and heights a toolpath cuts, from its feature or picked shapes, with its own depths. */
function targetOf(doc: BilldDocument, feature: CamFeature | null, spec: ToolpathSpec, { stock, turn }: Setup, values: NameLookup): Target | string {
  let region: Paths64;
  let top: number;
  let bottom: number | null;
  if (spec.inlay) {
    const half = inlayTarget(doc, spec, stock);
    if (typeof half === 'string') return half;
    if (half.part === 'pocket') {
      if (!isHere(doc, half.region)) return 'A picked shape isn’t on this stock';
      const here = doc.sheets && doc.sheets.count > 1 ? piecesOn(doc.sheets, stock, half.region).flat() : half.region;
      return { ...half, region: turn ? turnPaths(here, turn) : here, inlay: half };
    }
    return { ...half, inlay: half };
  }
  if (spec.shapes) {
    if (spec.shapes.length === 0) return 'Pick the shapes to cut';
    const r = pickedRegion(doc, spec.shapes);
    if (typeof r === 'string') return r;
    const here = doc.sheets && doc.sheets.count > 1 ? piecesOn(doc.sheets, stock, r).flat() : r;
    region = turn ? turnPaths(here, turn) : here;
    top = stock.top;
    bottom = null;
  } else {
    if (!feature) return 'What it cut is gone from the model';
    region = feature.region;
    top = feature.top;
    bottom = feature.bottom;
  }
  let startDepth = spec.startDepth;
  let cutDepth = spec.cutDepth;
  if (spec.startDepthExpr !== undefined) {
    const v = evalLength(spec.startDepthExpr, spec.startDepthUnits ?? doc.units, values);
    if (typeof v === 'string') return `Start depth: ${v}`;
    if (v < 0) return 'Start depth can’t be less than zero';
    startDepth = v;
  }
  if (spec.cutDepthExpr !== undefined) {
    const v = evalLength(spec.cutDepthExpr, spec.cutDepthUnits ?? doc.units, values);
    if (typeof v === 'string') return `Cut depth: ${v}`;
    if (v <= 0) return 'Cut depth must be more than zero';
    cutDepth = v;
  }
  if (startDepth !== undefined) top = stock.top - startDepth;
  if (cutDepth !== undefined) bottom = top - cutDepth;
  else if (spec.op === 'vcarve') bottom = null;
  else if (spec.shapes) return 'Enter the cut depth';
  else if (startDepth !== undefined) bottom = Math.min(bottom!, top);
  if (bottom === null) return top <= stock.bottom + 1e-6 ? 'It starts below the stock' : { region, top, bottom, through: false };
  // Pin holes go on into the table, as deep as the stock setup says. Other cuts go
  // as deep as typed, into the spoilboard too (Bill 12-27: "i want to be able to cut below the stock").
  if (feature?.kind === 'pins' && bottom < feature.bottom - 1e-6) return 'It cuts deeper than the stock';
  if (top - bottom < 1e-6) return 'Nothing to cut between start and cut depth';
  return { region, top, bottom, through: feature?.kind !== 'pins' && bottom <= stock.bottom + 1e-6 };
}

/** True when the area swept between `top` and `bottom` overlaps material the finished model keeps there. */
function cutsIntoModel(model: BuiltModel, swept: Paths64, top: number, bottom: number): boolean {
  let keep: Paths64 = [];
  for (const sl of model.slabs) if (sl.z1 > bottom + 1e-4 && sl.z0 < top - 1e-4) keep = unite(keep, sl.paths as Paths64);
  if (keep.length === 0) return false;
  return cutsInto(swept, keep);
}

/** A hair of slack for curves turned into short lines. Past that it is a line cut in the edge, however short. */
const cutsInto = (swept: Paths64, keep: Paths64) => areaMm2(meet(swept, offset(keep, -0.05))) > 0.001;

/**
 * Parts cut out by other toolpaths made from picked shapes. There may be no
 * model to say what has to stay, so an outside profile must keep off them. A
 * shape inside another isn't a neighbour: that is a raised part on a board.
 */
function neighbours(doc: BilldDocument, t: Toolpath): Paths64 {
  const cutOut = (x: Toolpath) => x.op === 'profileOutside' && x.shapes !== undefined;
  const own = cutOut(t) ? shapesRegion(doc, t.shapes!) : null;
  let out: Paths64 = [];
  if (!own) return out;
  for (const o of doc.toolpaths) {
    if (o === t || !cutOut(o)) continue;
    const r = shapesRegion(doc, o.shapes!);
    if (r && areaMm2(meet(own, r)) < MIN_AREA) out = unite(out, r);
  }
  return out;
}

/**
 * Cuts each separate area, going to the nearest one left each time. An area
 * the bit doesn't fit in is left out, unless it fits in none of them. Any
 * other trouble (tabs with no room) stops the toolpath. `done` gets the areas cut.
 */
function inTurn(areas: readonly Paths64[], list: MoveList, fits: (area: Paths64) => boolean, cut: (area: Paths64) => string | null, done: Paths64[]): string | null {
  const left = areas.map((area) => ({ area, at: centre(area) }));
  let error: string | null = null;
  while (left.length) {
    const from = Number.isNaN(list.x) ? left[0]!.at : [list.x, list.y];
    let next = 0;
    left.forEach((_, i) => {
      const d = (k: number) => Math.hypot(left[k]!.at[0] - from[0]!, left[k]!.at[1] - from[1]!);
      if (d(i) < d(next)) next = i;
    });
    const before = list.moves.length;
    const { area } = left.splice(next, 1)[0]!;
    const e = cut(area);
    if (!e) done.push(area);
    // Part of an area cut and then an error is a real problem; not fitting at all is not.
    else if (list.moves.length > before || fits(area)) return e;
    error ??= e;
  }
  return done.length ? null : error;
}

/** Areas earlier toolpaths cleared, and how deep. */
type Cleared = { area: Paths64; floor: number; /** The cut itself, when an end mill pocketed it. */ cut?: EarlierCut }[];

const OFF_STOCK = 'It’s outside the stock';
const blockOf = (s: StockBox): Paths64 => rectPaths(s.minX, s.minY, s.maxX, s.maxY);

/** True when all of an area is on the stock, going by its outer size: quick, and the usual case. */
function withinStock(area: Paths64, s: StockBox): boolean {
  const b = boundsOf(area);
  return b.minX >= s.minX && b.minY >= s.minY && b.maxX <= s.maxX && b.maxY <= s.maxY;
}

/** True when none of an area is on the stock. */
const missesStock = (area: Paths64, s: StockBox): boolean => !(withinStock(area, s) && areaMm2(area) >= MIN_AREA) && areaMm2(meet(area, blockOf(s))) < MIN_AREA;

/** True when earlier toolpaths took everything in the area down to `z`. */
function clearedTo(area: Paths64, z: number, cleared: Cleared): boolean {
  let gone: Paths64 = [];
  for (const c of cleared) if (c.floor <= z + 1e-6) gone = unite(gone, c.area);
  return areaMm2(minus(area, offset(gone, 0.05))) <= 0.05;
}

/**
 * The last few V-carves. The plan is worked out again on every change to the
 * document, and detailed artwork takes about a second to carve.
 */
const carved = new Map<string, VCarveResult | string>();
const KEEP_CARVED = 40;

function carveOnce(job: VCarveJob): VCarveResult | string {
  const { region, ...rest } = job;
  const key = JSON.stringify(rest) + region.map((p) => p.map((q) => `${q.x},${q.y}`).join(' ')).join('|');
  const r = carved.get(key) ?? vcarve(job);
  // Put back at the end, so the first one is always the longest unused.
  carved.delete(key);
  carved.set(key, r);
  if (carved.size > KEEP_CARVED) carved.delete(carved.keys().next().value!);
  return r;
}

/** How an end mill cuts with a toolpath's settings, before any finish passes. */
export function millParams(spec: Pick<ToolpathSpec, 'direction' | 'plungeStraight' | 'rampAngle'>, tool: Tool, cut: ResolvedCut, stock: StockBox): CutParams {
  // Nothing above the stock top is wood; below it nothing is assumed cleared by other toolpaths.
  return { r: tool.diameter / 2, stepover: cut.stepover * tool.diameter, stepdown: cut.stepdown, climb: spec.direction === 'climb', clear: stock.woodTop ?? stock.top, ramp: spec.plungeStraight ? null : { angle: spec.rampAngle } };
}

/** V-carve the area: to its outline at the start depth, and no deeper than the cut depth when one is set. */
function carveTarget(target: Target, spec: ToolpathSpec, tool: Tool, cut: ResolvedCut, stock: StockBox, clearing: CutParams | null): VCarveResult | string {
  const { region, top, bottom } = target;
  const angle = tool.angle!;
  // Bill (12-27): like a pocket, it always starts at its own start depth, whatever else is ticked.
  // Rapids still stop at the stock top. Whether earlier cuts made room for the bit above the start
  // only goes to the safety checker (`woodAbove`).
  const materialTop = top;
  const step = cut.stepover * tool.diameter;
  const r = carveOnce({
    region,
    top,
    materialTop,
    flatDepth: bottom === null ? null : top - bottom,
    cut: { bit: { angle, diameter: tool.diameter }, stepdown: cut.stepdown, stepover: target.inlay ? floorStep(angle, step, target.inlay.inlay.glueGap) : step, climb: spec.direction === 'climb' },
    clearing,
    safe: stock.safe,
    clearTop: stock.woodTop ?? stock.top,
  });
  return typeof r !== 'string' && r.bottom < stock.bottom - 1e-6 ? 'It cuts deeper than the stock' : r;
}

/**
 * How a V-carve's floor is cleared first. Bill (12-27): turning its clearing toolpath off doesn't change
 * the V-carve; only having one, and its bit, do. Without one, or not ready to cut, the V-bit does the whole floor.
 */
function clearedWith(doc: BilldDocument, carve: Toolpath | null, m: Material, values: NameLookup, stock: StockBox): CutParams | null {
  const own = carve && clearingFor(doc.toolpaths, carve.id);
  const c = own ? resolveToolpath(doc, own, values) : null;
  if (!c || typeof c === 'string') return null;
  const mill = resolveCut(c, m);
  return typeof mill === 'string' ? null : millParams(c, mill.tool, mill.cut, stock);
}

function planVCarve(doc: BilldDocument, target: Target, toolpath: Toolpath | null, spec: ToolpathSpec, tool: Tool, cut: ResolvedCut, m: Material, values: NameLookup, stock: StockBox, cleared: Cleared): Pick<PlannedRow, 'error'> & Partial<PlannedRow> {
  const { top } = target;
  const r = carveTarget(target, spec, tool, cut, stock, clearedWith(doc, toolpath, m, values, stock));
  if (typeof r === 'string') return { error: r };
  // For the safety checker only: wood earlier cuts leave above the start, where the bit (wider up there) goes through it.
  const room = top < stock.top - 1e-6 && clearedTo(target.region, top, cleared) && clearedTo(offset(target.region, (stock.top - top) * wallSlope(tool.angle!)), top, cleared);
  const woodAbove = top < stock.top - 1e-6 && !room ? { woodAbove: stock.top - top } : {};
  return { error: null, moves: r.carve, depth: top - r.bottom, ...woodAbove, seconds: moveSeconds(r.carve, { feed: cut.feed, plunge: cut.plunge, rapid: RAPID_SPEED }) };
}

/** The plug of a V-carved inlay, moved from the art to its own stock. */
function planPlug(doc: BilldDocument, half: InlayHalf, toolpath: Toolpath | null, spec: ToolpathSpec, tool: Tool, cut: ResolvedCut, m: Material, values: NameLookup, stock: StockBox): Pick<PlannedRow, 'error'> & Partial<PlannedRow> {
  const r = plugTarget(half, spec, tool, cut, stock, clearedWith(doc, toolpath, m, values, stock));
  if (typeof r === 'string') return { error: r };
  const moves = moved(r.carve, half.shift);
  return { error: null, moves, depth: stock.top - r.bottom, seconds: moveSeconds(moves, { feed: cut.feed, plunge: cut.plunge, rapid: RAPID_SPEED }) };
}

/** The whole plug at the art's own place, or why it can't be cut. */
function plugTarget(half: InlayHalf, spec: ToolpathSpec, tool: Tool, cut: ResolvedCut, stock: StockBox, clearing: CutParams | null): VCarveResult | string {
  const angle = tool.angle!;
  if (half.angle !== null && Math.abs(half.angle - angle) > 1e-6) return `Both halves need the same V-bit angle; the pocket uses ${half.angle}°`;
  const { inlay } = half;
  if (stock.top - stock.bottom <= inlay.pocketDepth - inlay.glueGap + inlay.sawGap + 1e-6) return 'The plug’s stock is too thin';
  return plugOnce({
    region: half.art,
    top: stock.top,
    pocketDepth: inlay.pocketDepth,
    glueGap: inlay.glueGap,
    sawGap: inlay.sawGap,
    margin: half.margin,
    cut: { bit: { angle, diameter: tool.diameter }, stepdown: cut.stepdown, stepover: floorStep(angle, cut.stepover * tool.diameter, inlay.sawGap), climb: spec.direction === 'climb' },
    clearing,
    safe: stock.safe,
  });
}

/** One face of the board, up on the table: everything in the coordinates it has then. */
interface Setup {
  readonly side: Side;
  readonly model: BuiltModel;
  readonly stock: StockBox;
  /** Null for the top, whose coordinates are the sketch's. */
  readonly turn: Turn | null;
  /** Cleared so far with this face up. */
  readonly cleared: Cleared;
  readonly two: { readonly second: boolean; /** Where the pins are, or empty. */ readonly pins: Paths64; /** The other face still has toolpaths after this one. */ readonly more: boolean } | null;
}

/** A pin hole is drilled when the bit is this close to its size, mm. */
export const PIN_FIT = 0.025;
/** Bits stay this far off the pins, mm. */
export const PIN_CLEAR = 0.5;

/**
 * A round hole the bit's own size: the bit goes straight down it, as there is
 * no room to go round. One it could go round inside, or is too big for, isn't.
 */
function sameSize(area: Paths64, d: number): boolean {
  if (area.length !== 1) return false;
  const width = 2 * Math.sqrt(areaMm2(area) / Math.PI);
  if (width <= d - PIN_FIT || width > d + 1) return false;
  const [cx, cy] = centre(area);
  // Every corner is as far from the middle; a square fails on its area.
  if (!area[0]!.every((q) => Math.abs(Math.hypot(q.x / SCALE - cx, q.y / SCALE - cy) - width / 2) < PIN_FIT)) return false;
  return areaMm2(offset(area, -d / 2)) < MIN_AREA;
}

/**
 * Straight down in steps of `stepdown`, lifting out each time to clear the chips.
 * `clear`: the height down to which rapids may come before the first plunge (wood below it may still be there).
 */
export function drill(region: Paths64, from: number, bottom: number, stepdown: number, list: MoveList, clear = from) {
  for (const path of region) {
    const xs = path.map((p) => p.x / SCALE);
    const ys = path.map((p) => p.y / SCALE);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2;
    const y = (Math.min(...ys) + Math.max(...ys)) / 2;
    let done = Math.max(from, clear);
    for (const z of passDepths(from, bottom, stepdown)) {
      list.travelTo(x, y, done + APPROACH);
      list.plunge(z);
      done = z;
    }
    list.retract();
  }
}

/**
 * Whether tabs reach the part. They stand at the very bottom of the cut, where
 * a part shaped on both faces may have no edge left for them to hold.
 */
function tabsHold(s: Setup, centres: readonly (readonly [number, number])[], r: number, bottom: number, height: number): boolean {
  // Stock still under the part holds it, unless the other face is yet to take that away.
  if (s.two!.second && s.model.zMin !== null && bottom + height <= s.model.zMin + 1e-6) return true;
  return centres.every(([x, y]) => {
    const near = discs([{ x, y }], r + 0.5);
    let held = 0;
    for (const sl of s.model.slabs) {
      const h = Math.min(sl.z1, bottom + height) - Math.max(sl.z0, bottom);
      if (h > 0 && areaMm2(meet(sl.paths as Paths64, near)) > 0.02) held += h;
    }
    return held >= height / 2;
  });
}

/** Tabs of the toolpaths around one, and where to put its own. */
interface TabWork {
  readonly others: readonly TabStrip[];
  /** By the pieces of its area, filled in as they are placed. */
  readonly own: TabStrip[][];
  /** Where the first plan put them. */
  readonly mine: readonly TabStrip[][];
}

/** Why a V-carve can't be cut where it is, before its path is worked out, or null. Its clearing stops for the same reasons. */
function carveBlocked(target: Target, angle: number, setup: Setup): string | null {
  const { stock, two } = setup;
  if (missesStock(target.region, stock)) return OFF_STOCK;
  if (!two) return null;
  // Above the start depth the bit is wider than the area.
  const wide = offset(target.region, (stock.top - target.top) * wallSlope(angle) + PIN_CLEAR);
  return areaMm2(meet(wide, two.pins)) > 0.01 ? 'The bit would hit a pin' : null;
}

/** A toolpath ready to be planned: the feature it cuts, and its equations worked out (or why they can't be). */
interface Ready {
  readonly t: Toolpath;
  readonly f: CamFeature | null;
  readonly spec: Toolpath | string;
}

/** The end mill's share of a V-carve: its flat floor, worked out together with the V-carve so the two always match. */
function planClearing(doc: BilldDocument, setup: Setup, toolpath: Toolpath, spec: Toolpath, carve: Ready | undefined, m: Material, values: NameLookup): PlannedRow {
  const { stock, cleared } = setup;
  const none = { feature: null, toolpath, spec, tool: null, cut: null, moves: [] as Move[], seconds: 0, through: false, depth: null, side: setup.side };
  if (!carve) return { ...none, error: 'The V-carve it clears is gone' };
  const { name } = carve.t;
  if (typeof carve.spec === 'string') return { ...none, error: `${name}: ${carve.spec}` };
  const target = targetOf(doc, carve.f, carve.spec, setup, values);
  if (typeof target === 'string') return { ...none, error: `${name}: ${target}` };
  if (target.bottom === null) return { ...none, error: `Enter a flat depth for ${name}` };
  const vbit = resolveCut(carve.spec, m);
  if (typeof vbit === 'string') return { ...none, error: `${name}: ${vbit}` };
  const mill = resolveCut(spec, m);
  if (typeof mill === 'string') return { ...none, error: mill };
  const { tool, cut } = mill;
  const row = { ...none, tool, cut, depth: target.top - target.bottom };
  const params = millParams(spec, tool, cut, stock);
  if (target.inlay?.part === 'plug') {
    const plug = carveBlocked(target, vbit.tool.angle!, setup) ?? plugTarget(target.inlay, carve.spec, vbit.tool, vbit.cut, stock, params);
    if (typeof plug === 'string') return { ...row, error: `${name}: ${plug}` };
    const moves = moved(plug.clear, target.inlay.shift);
    return { ...row, moves, error: null, ...(moves.length ? {} : { nothing: true }), seconds: moveSeconds(moves, { feed: cut.feed, plunge: cut.plunge, rapid: RAPID_SPEED }) };
  }
  const r = carveBlocked(target, vbit.tool.angle!, setup) ?? carveTarget(target, carve.spec, vbit.tool, vbit.cut, stock, params);
  if (typeof r === 'string') return { ...row, error: `${name}: ${r}` };
  // An inlay keeps its clearing while the art changes: where the bit doesn't fit, the V-bit does the floor.
  if (r.clear.length === 0 && carve.t.inlay) return { ...row, error: null, nothing: true };
  if (r.clear.length === 0) return { ...row, error: 'The bit is too big to fit' };
  cleared.push({ area: r.milled, floor: target.bottom, cut: { moves: r.clear, r: tool.diameter / 2 } });
  // Starts at the V-carve's start depth whatever else is cut; the first pass takes the wood above too.
  const woodAbove = target.top < stock.top - 1e-6 ? { woodAbove: stock.top - target.top } : {};
  return { ...row, moves: r.clear, error: null, ...woodAbove, seconds: moveSeconds(r.clear, { feed: cut.feed, plunge: cut.plunge, rapid: RAPID_SPEED }) };
}

/** The pocket a bigger bit of radius `r` would cut in `region`: one level at the floor, all it can reach. */
function biggerCut(region: Paths64, top: number, bottom: number, r: number, p: CutParams, stock: StockBox): EarlierCut[] {
  const big = new MoveList(stock.safe);
  const failed = pocket(region, top, bottom, { r, stepover: 0.4 * 2 * r, stepdown: top - bottom + 1, climb: p.climb, clear: stock.woodTop ?? stock.top, ramp: null }, big);
  return failed ? [] : [{ moves: big.moves, r }];
}

/** A smaller bit behind a pocket: the pocket's own area and depths, cut only where wood is left. */
function planRest(doc: BilldDocument, setup: Setup, toolpath: Toolpath, spec: Toolpath, lead: Ready | undefined, m: Material, values: NameLookup, work: TabWork): PlannedRow {
  const none = { feature: null, toolpath, spec, tool: null, cut: null, moves: [] as Move[], seconds: 0, through: false, depth: null, side: setup.side };
  if (!lead) return { ...none, error: 'The pocket it follows is gone' };
  const { name } = lead.t;
  if (typeof lead.spec === 'string') return { ...none, error: `${name}: ${lead.spec}` };
  // Bill (12-27): its moves follow its own settings only. What the bigger bit left is worked out from
  // that bit's size (restFrom), never from whether that toolpath is on, where it is, or what it cuts.
  const from = toolpath.restFrom ?? m.tools.find((t) => t.id === lead.t.toolId)?.diameter;
  if (from === undefined) return { ...none, error: 'Enter the bigger bit’s size' };
  const { shapes, startDepth, startDepthExpr, startDepthUnits, cutDepth, cutDepthExpr, cutDepthUnits, leaveSides, leaveBottom } = lead.spec;
  const own: ToolpathSpec = { ...spec, shapes, startDepth, startDepthExpr, startDepthUnits, cutDepth, cutDepthExpr, cutDepthUnits, leaveSides, leaveBottom, bottomFinish: undefined, sideFinish: undefined };
  return { ...planRow(doc, setup, lead.f, toolpath, own, m, values, [], work, from / 2), feature: null, spec };
}

/** `rest`: cut only what a bigger bit of this radius leaves in the same pocket. */
function planRow(doc: BilldDocument, setup: Setup, feature: CamFeature | null, toolpath: Toolpath | null, spec: ToolpathSpec, m: Material, values: NameLookup, beside: Paths64, work: TabWork, rest?: number): PlannedRow {
  const { model, stock, cleared, two, side: face } = setup;
  const target = targetOf(doc, feature, spec, setup, values);
  const known = { side: face, ...(typeof target === 'string' ? { through: false, depth: null } : { through: target.through, depth: target.bottom === null ? null : target.top - target.bottom }) };
  const empty = { feature, toolpath, spec, moves: [] as Move[], seconds: 0, ...known };
  if (typeof target === 'string') return { ...empty, tool: null, cut: null, error: target };
  const r = resolveCut(spec, m);
  if (typeof r === 'string') return { ...empty, tool: null, cut: null, error: r };
  const { tool, cut } = r;
  if (feature && !spec.shapes && !OPS_FOR[feature.kind].includes(spec.op)) return { ...empty, tool, cut, error: 'That operation doesn’t fit this feature' };
  // A hair of slack, so a shape drawn on the edge of the stock is inside it.
  const over = !withinStock(target.region, stock) && areaMm2(minus(target.region, offset(blockOf(stock), 0.02))) > 0 ? { warning: 'Part of it is outside the stock' } : {};
  if (spec.op === 'vcarve') {
    const stop = carveBlocked(target, tool.angle!, setup);
    const carve = stop ? { error: stop } : target.inlay?.part === 'plug' ? planPlug(doc, target.inlay, toolpath, spec, tool, cut, m, values, stock) : planVCarve(doc, target, toolpath, spec, tool, cut, m, values, stock, cleared);
    return { ...empty, tool, cut, ...(carve.error ? {} : over), ...carve };
  }
  if (missesStock(target.region, stock)) return { ...empty, tool, cut, error: OFF_STOCK };
  const { top, bottom: depthBottom, through } = target;
  const radius = tool.diameter / 2;
  // Surfacing runs just far enough past the stock for the round bit to clear its corners.
  const past = radius * (1 - Math.SQRT1_2) + 0.05;
  const surfacing = feature?.kind === 'surface' && !spec.shapes;
  const line = surfacing ? rectPaths(stock.minX - past, stock.minY - past, stock.maxX + past, stock.maxY + past) : target.region;
  if (depthBottom === null) return { ...empty, tool, cut, error: 'Enter the cut depth' };
  // Surfacing has no sides: a lip along the edge would be all a turned-over board rests on.
  const leaveSides = surfacing ? 0 : (spec.leaveSides ?? 0);
  const leaveBottom = spec.leaveBottom ?? 0;
  // Material to leave moves the wall off the line (into the waste when
  // negative) and the floor off the cut depth.
  const sideSign = spec.op === 'profileOutside' ? 1 : -1;
  const region = leaveSides !== 0 ? offset(line, sideSign * leaveSides) : line;
  const bottom = depthBottom + leaveBottom;
  if (bottom >= top - 1e-6) return { ...empty, tool, cut, error: 'Material to leave on the bottom is as deep as the cut' };
  if (areaMm2(region) < 1e-6) return { ...empty, tool, cut, error: 'Material to leave on the sides closes up the shape' };
  const climb = spec.direction === 'climb';
  // Multiple depths off: the whole depth in one pass.
  const p = spec.singleDepth ? { ...millParams(spec, tool, cut, stock), stepdown: stock.top - bottom + 1 } : millParams(spec, tool, cut, stock);
  const bf = spec.op === 'pocket' ? spec.bottomFinish : undefined;
  const sf = spec.sideFinish;
  if (sf && sf.step === undefined) return { ...empty, tool, cut, error: 'Enter the side finish step' };
  const sideLeave = sf ? sf.passes * sf.step! : 0;
  const floorLeave = bf ? Math.min(bf.leave, top - bottom) : 0;
  const list = new MoveList(stock.safe);
  if (feature?.kind === 'pins') {
    const width = 2 * Math.sqrt(areaMm2([region[0]!]) / Math.PI);
    let error: string | null = null;
    if (Math.abs(width - tool.diameter) < PIN_FIT) drill(region, stock.top, bottom, cut.stepdown, list);
    else error = pocket(region, top, bottom, p, list);
    if (error) return { ...empty, tool, cut, error };
    return { ...empty, tool, cut, moves: list.moves, error: null, seconds: moveSeconds(list.moves, { feed: cut.feed, plunge: cut.plunge, rapid: RAPID_SPEED }) };
  }
  if (two && !two.second && two.more && through && leaveBottom <= 0 && spec.op === 'profileOutside' && spec.tabs === 0) {
    return { ...empty, tool, cut, error: 'It needs tabs: the part would come loose before the board is turned over' };
  }
  // Tabs stand on the stock bottom, also when the cut goes into the spoilboard.
  // Bill (12-27): tab width and height are the toolpath's own, and tabs can stand at picked spots.
  const tabHeight = spec.tabHeight ?? m.tabHeight;
  // Tabs go wherever they are ticked, through or not: Bill's cut stopped 0.005" short and lost them.
  const tabs = spec.op !== 'pocket' && spec.tabs > 0 ? { count: spec.tabs, width: spec.tabWidth ?? m.tabWidth, height: tabHeight + Math.max(0, stock.bottom - bottom), ...(spec.tabPoints ? { at: [] } : {}) } : null;
  const side = spec.op === 'profileOutside' ? 'outside' : 'inside';
  const areas = pieces(region);
  // Picked tabs, by the area each is on. They are picked on the drawing, so they turn over with the board.
  const picked = areas.map((): Pt[] => []);
  if (tabs?.at) {
    if (!spec.tabPoints?.length) return { ...empty, tool, cut, error: 'Pick where the tabs go' };
    for (const q of spec.tabPoints) {
      const { x, y } = setup.turn ? turnXY(q, setup.turn) : q;
      const far = areas.map((a) => distanceTo(a, [x, y]));
      const nearest = Math.min(...far);
      // Never a tab less without saying so.
      if (nearest > PICK_REACH + radius) return { ...empty, tool, cut, error: 'A tab spot is off the cut: pick the tabs again' };
      picked[far.indexOf(nearest)]!.push([x, y]);
    }
    if (picked.some((on) => !on.length)) return { ...empty, tool, cut, error: 'Pick a tab spot on every shape' };
  }
  const drills = tool.type === 'flat' && spec.op !== 'profileOutside' ? areas.filter((a) => sameSize(a, tool.diameter)) : [];
  const isDrill = (area: Paths64) => drills.length > 0 && (areas.length === 1 || drills.includes(area));
  // Never cut into what the model keeps: a neighbouring part closer than the
  // bit, or a part standing inside a hole.
  const sweptOf = (reg: Paths64): Paths64 => {
    if (spec.op === 'pocket') return reg;
    const toPaths = (ls: readonly (readonly (readonly [number, number])[])[]) => ls.map((l) => l.map(([x, y]) => ({ x: Math.round(x * SCALE), y: Math.round(y * SCALE) })));
    let out: Paths64 = [];
    for (const r of new Set([radius, radius + sideLeave])) {
      const loops = pieces(reg).flatMap((a) => {
        const own = profileLoops(a, side, { ...p, r });
        return typeof own === 'string' ? [] : own;
      });
      if (loops.length) out = unite(out, sweptByLoops(toPaths(loops), radius));
    }
    if (reg === region) for (const a of drills) out = unite(out, a);
    return out;
  };
  const swept = sweptOf(region);
  // An overcut asked for with negative material to leave is allowed; the
  // check is on what the toolpath would cut without it.
  const sweptAsDrawn = leaveSides < 0 ? sweptOf(line) : swept;
  // What the bit really reaches: a pocket's sharp inside corners keep their wood.
  const reachedIn = (area: Paths64) => {
    if (spec.op !== 'pocket') return meet(swept, area);
    const open = offset(offset(area, -radius), radius);
    return drills.reduce<Paths64>((all, a) => (a === area || area === region ? unite(all, a) : all), open);
  };
  const reached = spec.op === 'pocket' ? reachedIn(region) : swept;
  // Bill (12-27): turning one toolpath off never changes another's moves, so it
  // always starts at its own start depth. Rapids still stop at the stock top,
  // whatever is ticked, and the bit goes down from there at the plunge rate.
  // Nothing is said about it (Bill: "it just needs to be the G-code for its job");
  // `woodAbove` is only for the safety checker.
  const from = top;
  const woodAbove = top < stock.top - 1e-6 && !clearedTo(reached, top, cleared);
  const tabCentres: TabPlan['centres'] = [];
  // Separate areas are finished one at a time, nearest next, instead of hopping between them on every pass.
  const cutWith = (region: Paths64, tabs: Tabs | null, list: MoveList): string | null => {
    if (isDrill(region)) {
      // The hole comes out whole: no loose middle to hold, and no wall left to finish.
      drill(region, from, bottom, cut.stepdown, list, stock.woodTop ?? stock.top);
      return null;
    }
    const k = Math.max(0, areas.indexOf(region));
    if (tabs?.at) tabs = { ...tabs, at: picked[k]! };
    // Pieces of one toolpath lift over each other's tabs, like separate toolpaths do.
    const others = [...work.others, ...work.mine.filter((_, i) => i !== k).flat()];
    const tabPlan: TabPlan = { centres: [], starts: [], span: 0, strips: (work.own[k] = []) };
    let error: string | null;
    list.stage = 0;
    // Roughing leaves the finish allowances on the walls and floor.
    if (spec.op === 'pocket') {
      const rough = sideLeave > 0 ? offset(region, -sideLeave) : region;
      // Roughing also runs when only the wood above the start is left to step down through.
      const roughs = floorLeave < top - bottom - 1e-9 || from > top + 1e-9;
      error = roughs ? pocket(rough, from, bottom + floorLeave, p, list) : null;
      // Floor passes share the allowance; with none left they run again at the floor.
      const levels = Array.from({ length: bf?.passes ?? 0 }, (_, i) => bottom + (floorLeave * (bf!.passes - 1 - i)) / bf!.passes);
      if (roughs && bf) list.stage++;
      if (!error && bf) error = pocket(rough, bottom + floorLeave, bottom, { ...p, stepover: (bf.stepover ?? cut.stepover) * tool.diameter, clear: roughs ? bottom + floorLeave : stock.top }, list, levels);
    } else error = profile(region, from, bottom, side, { ...p, r: radius + sideLeave }, tabs, list, tabPlan, others);
    // Then the walls, one step at a time, ending exactly on the line, at their own feed. A repeat runs the last one again.
    list.feed = sf?.feed;
    for (let k = 1; !error && sf && k <= sf.passes + (sf.repeat ? 1 : 0); k++) {
      list.stage++;
      const left = sideLeave - Math.min(k, sf.passes) * sf.step!;
      const fp = { ...p, r: radius + Math.max(0, left), climb: sf.reverse ? !climb : climb, stepdown: sf.depth ?? p.stepdown };
      error = profile(region, from, bottom, side, fp, tabs, list, tabPlan, others);
    }
    list.feed = undefined;
    tabCentres.push(...tabPlan.centres);
    return error;
  };
  // An inlay's size follows its art, so it gets as many of its tabs as fit, but never fewer than `least`.
  const asManyTabs = (least: number, cutIt: (tabs: Tabs | null, list: MoveList) => string | null): string | null => {
    let failed: string | null = null;
    for (let n = tabs?.count ?? 0; n >= (tabs ? least : 0); n--) {
      const tried = new MoveList(stock.safe);
      failed = cutIt(n && tabs ? { ...tabs, count: n } : null, tried);
      if (failed === null) {
        list.append(tried);
        return null;
      }
    }
    return failed;
  };
  const cutPiece = (region: Paths64) => (target.inlay ? asManyTabs(1, (t, l) => cutWith(region, t, l)) : cutWith(region, tabs, list));
  // An insert's own holes are cut first, while everything still holds.
  for (const hole of target.inlay?.holes ?? []) {
    const failed = asManyTabs(0, (t, l) => profile([hole], from, bottom, 'inside', p, t, l, undefined, work.others));
    if (failed) return { ...empty, tool, cut, error: failed };
  }
  const fits = (area: Paths64) => side === 'outside' || areaMm2(offset(area, -(radius + sideLeave))) > 0;
  const done: Paths64[] = [];
  const left = rest === undefined ? null : restPocket(region, stock.woodTop ?? stock.top, bottom, p, biggerCut(region, top, bottom, rest, p, stock), list);
  const error = left ? left.error : areas.length > 1 ? inTurn(areas, list, fits, cutPiece, done) : cutPiece(region);
  if (error) return { ...empty, tool, cut, error };
  if (left?.nothing) return { ...empty, tool, cut, region, error: null, nothing: true };
  // Counted as drawn: wood left on the sides can already join two of them.
  const parts = spec.op === 'profileOutside' ? pieces(line).length : 0;
  // Parts closer together than the bit would be cut around as one, and never come apart.
  if (parts > 1 && pieces(offset(region, radius + sideLeave)).length < parts) return { ...empty, tool, cut, error: 'The bit doesn’t fit between the parts' };
  if (target.inlay?.holes.length) {
    const loops = target.inlay.holes.map((h) => offset([h], -radius)).flat();
    if (areaMm2(meet(sweptByLoops(loops, radius), offset(region, -0.05))) > 0.05) return { ...empty, tool, cut, error: 'The bit doesn’t fit between the parts' };
  }
  // Parts beside it are checked against the real path: leaving wood on the sides moves the bit closer to them.
  const hitsNext = cutsInto(swept, beside);
  // An inlay is meant to go into the part it is on.
  if (hitsNext || (!target.inlay && cutsIntoModel(model, sweptAsDrawn, stock.top, Math.max(bottom, depthBottom)))) return { ...empty, tool, cut, error: 'The bit would cut into the part next to it' };
  if (two && feature?.kind !== 'surface' && areaMm2(meet(offset(swept, PIN_CLEAR), two.pins)) > 0.01) return { ...empty, tool, cut, error: 'The bit would hit a pin' };
  // Wood left on the sides stands between the tabs and the part.
  if (two && tabs && side === 'outside' && !tabsHold(setup, tabCentres, Math.max(radius, radius + sideLeave + leaveSides), Math.max(bottom, stock.bottom), tabHeight)) {
    return { ...empty, tool, cut, error: 'The part has no edge there for the tabs to hold' };
  }
  // Areas left out still have their wood: a later toolpath must not come down fast into them.
  const skipped = !left && done.length < areas.length && areas.length > 1;
  cleared.push({
    // Rest machining leaves the middle to the bigger bit, which may not have been there yet.
    area: left ? (sweptFloor({ moves: list.moves, r: radius })?.area ?? []) : skipped ? done.reduce<Paths64>((all, a) => unite(all, reachedIn(a)), []) : reached,
    floor: bottom,
    ...(spec.op === 'pocket' ? { cut: { moves: list.moves, r: radius } } : {}),
  });
  const seconds = moveSeconds(list.moves, { feed: cut.feed, plunge: cut.plunge, rapid: RAPID_SPEED });
  // Rest machining steps down from the stock top on its own.
  const above = woodAbove && !left ? { woodAbove: stock.top - top } : {};
  const note = skipped ? { warning: 'The bit doesn’t fit in part of it' } : {};
  const into = bottom < stock.bottom - 1e-6 ? { into: stock.bottom - bottom } : {};
  return { feature, toolpath, spec, tool, cut, moves: list.moves, region, error: null, ...note, ...over, ...above, ...into, seconds, ...known };
}

/**
 * A pocket goes round the holes through its floor and leaves them to their own
 * toolpaths. With none on, the wood in the hole stays standing: say so.
 */
function sayPlugs(rows: readonly PlannedRow[], features: ReadonlyMap<string, CamFeature>, doc: BilldDocument): PlannedRow[] {
  const cut = new Set(rows.filter((r) => r.toolpath?.enabled && r.feature).map((r) => r.feature!.key));
  const uncut = [...features.values()].filter((f) => f.kind === 'hole' && !cut.has(f.key));
  if (!uncut.length) return [...rows];
  // One cut by a toolpath made from picked shapes is no plug.
  const drawn = doc.toolpaths.flatMap((t) => (t.enabled && t.shapes && !leaderOf(t) ? (shapesRegion(doc, t.shapes) ?? []) : []));
  const plugs = uncut.filter((f) => areaMm2(minus(f.region, drawn)) > MIN_AREA);
  return rows.map((r) => {
    const f = r.feature && features.get(r.feature.key);
    if (f?.kind !== 'pocket' || r.error || r.warning || !r.moves.length) return r;
    const inIt = plugs.filter((h) => areaMm2(meet(offset(h.region, 0.05), f.region)) > 0.01);
    if (!inIt.length) return r;
    return { ...r, warning: `Leaves the wood in ${inIt.map((h) => h.name).join(', ')} standing: no toolpath cuts it` };
  });
}

/**
 * Where the planning has got to. It hands one back before each toolpath, so a
 * background worker can say how far it is, and stop when nobody wants the
 * answer any more. `survey` comes first, once: the plan with no toolpaths in it.
 */
export interface PlanStep {
  readonly at: number;
  readonly of: number;
  readonly survey?: CamPlan;
}

/** Work through steps without stopping between them. */
export function finish<R>(steps: Generator<PlanStep, R>): R {
  for (;;) {
    const s = steps.next();
    if (s.done) return s.value;
  }
}

/** Counts toolpaths as they are planned. */
class Count {
  private at = 0;
  constructor(private of: number) {}
  more(n: number) {
    this.of += n;
  }
  next = (): PlanStep => ({ at: ++this.at, of: Math.max(this.of, this.at) });
}

/** A turned-off cut whose tabs the cuts beside it still lift over. */
const offCutOut = (t: Toolpath, spec: ToolpathSpec | string): spec is ToolpathSpec => typeof spec !== 'string' && spec.tabs > 0 && spec.op !== 'pocket' && spec.op !== 'vcarve' && !isReliefOp(t.op) && !leaderOf(t) && t.side !== 'bottom';

/** A toolpath ready to be planned, more than once when its neighbours' tabs matter. */
interface Planned {
  readonly spec: ToolpathSpec;
  readonly plan: (work: TabWork, cleared: Cleared) => PlannedRow;
  /**
   * A cut-out that is turned off: planned only so the others lift over its tabs
   * whether it is on or not (Bill 12-27), then shown as this.
   */
  readonly off?: PlannedRow;
}

/**
 * Plan toolpaths that are cut in one job: each lifts over the others' tabs,
 * and a part whose tabs hold on to nothing is refused.
 */
function* planTogether(
  list: readonly Planned[],
  count: Count,
  cleared: Cleared,
  stock: StockBox,
  m: Material,
  /** What the board's other face has lost, for the second face of a two-sided job. */
  under: readonly Finished[] = [],
): Generator<PlanStep, PlannedRow[]> {
  const strips: TabStrip[][][] = list.map(() => []);
  const seen: Cleared[] = [];
  const rows: PlannedRow[] = [];
  for (const [i, x] of list.entries()) {
    yield count.next();
    seen.push([...cleared]);
    // One turned off clears nothing for the others.
    rows.push(x.plan({ others: [], own: strips[i]!, mine: [] }, x.off ? [...cleared] : cleared));
  }
  // Where every tab stands is known only now: plan the cuts beside them again.
  for (const [i, x] of list.entries()) {
    const { error, region, tool } = rows[i]!;
    if (x.off || x.spec.op === 'pocket' || error || !region || !tool) continue;
    const near = boundsOf(region);
    const others = strips
      .filter((_, j) => j !== i && !rows[j]!.error)
      .flat(2)
      .filter((s) => {
        const far = s.half + s.back + s.reach + 2 * tool.diameter;
        return s.c[0] > near.minX - far && s.c[0] < near.maxX + far && s.c[1] > near.minY - far && s.c[1] < near.maxY + far;
      });
    if (others.length || strips[i]!.length > 1) {
      count.more(1);
      yield count.next();
      rows[i] = x.plan({ others, own: [], mine: strips[i]! }, [...seen[i]!]);
    }
  }
  // Those turned off were only there for their tabs.
  for (const [i, x] of list.entries()) if (x.off) rows[i] = x.off;
  const held = rows.filter((r) => r.spec.op === 'profileOutside' && r.spec.tabs > 0 && r.through && !r.error && r.region && (r.spec.leaveBottom ?? 0) <= 0);
  if (held.length === 0) return rows;
  const cuts = [...under, ...rows.filter((r) => r.tool && r.moves.length > 0).map((r) => ({ moves: r.moves, r: reachLow(r, m) }))];
  const parts = held.flatMap((r) => pieces(r.region!).map((area) => ({ r, area })));
  const loose = looseParts(parts.map((p) => p.area), cuts, stock, Math.max(...held.map((r) => r.spec.tabHeight ?? m.tabHeight)));
  const bad = new Set(parts.filter((_, i) => loose[i]).map((p) => p.r));
  return rows.map((r) => (bad.has(r) ? { ...r, moves: [], seconds: 0, error: 'The tabs have nothing to hold on to: use more tabs or move the parts apart' } : r));
}

/** Half the width a bit cuts at tab height when it goes right down to the bottom. */
function reachLow(r: PlannedRow, m: Material): number {
  const wide = r.tool!.diameter / 2;
  return r.spec.op === 'vcarve' ? Math.min(wide, m.tabHeight * wallSlope(r.tool!.angle!)) : wide;
}

function boundsOf(paths: Paths64): { minX: number; minY: number; maxX: number; maxY: number } {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const path of paths) {
    for (const q of path) {
      b.minX = Math.min(b.minX, q.x / SCALE);
      b.minY = Math.min(b.minY, q.y / SCALE);
      b.maxX = Math.max(b.maxX, q.x / SCALE);
      b.maxY = Math.max(b.maxY, q.y / SCALE);
    }
  }
  return b;
}


/**
 * The feature a toolpath cuts. The first toolpath for one of a pattern's holes
 * takes them all; the rest have nothing left to cut.
 */
function claim(byKey: ReadonlyMap<string, CamFeature>, taken: Set<string>, t: Toolpath): CamFeature | null {
  if (t.shapes || leaderOf(t) || t.inlay) return null;
  const f = byKey.get(t.key);
  if (f) return f;
  const group = featureFor(byKey, t.key);
  if (!group || taken.has(group.key)) return null;
  taken.add(group.key);
  return group;
}

/** Cuts from the bottom on the open board, which a board set to one side leaves out. */
function bottomCutsHere(doc: BilldDocument): BuildStep[] {
  const cuts = doc.steps.filter((s) => s.enabled && s.kind === 'cut' && s.side === 'bottom');
  const open = activeBoard(doc);
  if (!open || !cuts.length) return cuts;
  const spans = boardSpans(doc);
  const loops = loopTable(doc);
  return cuts.filter((s) => pieces(stepPaths(doc, s.profiles, loops) ?? []).some((p) => boardUnder(spans, p) === open.id));
}

/** A row that isn't planned: turned off, or something stands in the way before any cutting is worked out. */
function unplanned(feature: CamFeature | null, toolpath: Toolpath, spec: ToolpathSpec | string, side: Side, error: string | null = null): PlannedRow {
  const why = !toolpath.enabled ? null : typeof spec === 'string' ? spec : error;
  return { feature, toolpath, spec: typeof spec === 'string' ? toolpath : spec, tool: null, cut: null, moves: [], error: why, seconds: 0, through: false, depth: null, side };
}

/** The 3D toolpaths, by id. Asks the carver once. */
function carvedRows(doc: BilldDocument, stock: StockBox, ready: readonly Ready[], m: Material, values: NameLookup, carver: Carver): Map<string, PlannedRow> {
  const list = ready.flatMap(({ t, spec }) => (isReliefOp(t.op) && t.enabled && t.side !== 'bottom' && typeof spec !== 'string' ? [{ ...spec, id: t.id }] : []));
  const rows = new Map<string, PlannedRow>();
  if (list.length === 0) {
    // Nothing is wanted any more: a background carver can stop.
    carver({ stock, reliefs: [], tops: [], ops: [] });
    return rows;
  }
  const carved = planCarving({ ...doc, toolpaths: list }, stock, m, values, (t) => resolveCut(t, m), carver);
  for (const spec of list) {
    const c = carved.get(spec.id)!;
    const moves = c.error || !c.result ? [] : c.result.moves;
    const seconds = c.cut ? moveSeconds(moves, { feed: c.cut.feed, plunge: c.cut.plunge, rapid: RAPID_SPEED }) : 0;
    rows.set(spec.id, { feature: null, toolpath: doc.toolpaths.find((t) => t.id === spec.id)!, spec, tool: c.tool, cut: c.cut, moves, error: c.error, ...(c.error === PENDING ? { pending: true } : {}), seconds, through: false, depth: c.depth, side: 'top' });
  }
  return rows;
}

function* planTwoSided(doc: BilldDocument, model: BuiltModel, full: StockBox, uncut: readonly BuildStep[], carver: Carver): Generator<PlanStep, CamPlan> {
  const stock = doc.stock!;
  const m = stock.material;
  const two = stock.twoSided!;
  const first = two.first;
  const second = otherSide(first);
  const turn = turnOf(two.turn, full);
  const { own, through, on } = twoSidedFeatures(doc, model, full, turn);
  const byKey = new Map([...own, ...through].map((f) => [f.key, f]));
  const taken = new Set(doc.toolpaths.map((t) => t.key));
  const values = camValues(doc, model, full);
  const pins = pinCentres(stock, full);
  const pinArea = pins.length ? discs(pins, two.pins!.diameter / 2) : [];
  const sideOf = (t: { readonly side?: 'bottom' }): Side => t.side ?? 'top';
  const setupFor = (side: Side, box: StockBox, more: boolean, cleared: Cleared): Setup => ({
    side,
    model: side === 'bottom' ? turnModel(model, turn) : model,
    stock: box,
    turn: side === 'bottom' ? turn : null,
    cleared,
    two: { second: side === second, pins: pinArea, more },
  });

  const ready = doc.toolpaths.map((t): Ready => ({ t, f: claim(byKey, taken, t), spec: resolveToolpath(doc, t, values) }));
  // One question for all 3D toolpaths: the carver drops older ones. They are the same whatever is suggested.
  let models: Map<string, PlannedRow> | null = null;
  const jobsOn = (setup: Setup) =>
    ready
      .filter(({ t }) => sideOf(t) === setup.side)
      .map(({ t, f: found, spec }): Planned => {
        const f = found && on(found, setup.side, setup.stock);
        const as = (row: PlannedRow): Planned => ({ spec: row.spec, plan: () => row });
        // A cut-out turned off still has its tabs lifted over by its neighbours, so turning it off changes nothing else.
        if (!t.enabled && offCutOut(t, spec) && !(f && f.side !== setup.side)) {
          const next = neighbours(doc, t);
          const beside = setup.turn ? turnPaths(next, setup.turn) : next;
          return { spec, off: unplanned(f, t, spec, setup.side), plan: (work, cleared) => planRow(doc, { ...setup, cleared }, f, t, spec, m, values, beside, work) };
        }
        if (!t.enabled || typeof spec === 'string') return as(unplanned(f, t, spec, setup.side));
        if (isReliefOp(t.op)) {
          if (setup.side === 'bottom') return as(unplanned(null, t, spec, 'bottom', '3D models are carved from the top'));
          models ??= carvedRows(doc, setup.stock, ready, m, values, carver);
          return as(models.get(t.id)!);
        }
        if (f && f.side !== setup.side) return as(unplanned(f, t, spec, setup.side, `It is cut from the ${f.side}`));
        if (leaderOf(t)) {
          const lead = ready.find((r) => leads(r.t, t));
          const held = lead && { ...lead, f: lead.f && on(lead.f, setup.side, setup.stock) };
          if (held && sideOf(held.t) !== setup.side) return as(unplanned(f, t, spec, setup.side, `It is cut from the ${sideOf(held.t)}`));
          if (held?.f && held.f.side !== setup.side) return as(unplanned(f, t, spec, setup.side, `It is cut from the ${held.f.side}`));
          return { spec, plan: (work, cleared) => (t.rest ? planRest(doc, { ...setup, cleared }, t, spec, held, m, values, work) : planClearing(doc, { ...setup, cleared }, t, spec, held, m, values)) };
        }
        const next = neighbours(doc, t);
        const beside = setup.turn ? turnPaths(next, setup.turn) : next;
        return { spec, plan: (work, cleared) => planRow(doc, { ...setup, cleared }, f, t, spec, m, values, beside, work) };
      });
  const rows = new Map<string, PlannedRow>();
  const count = new Count(doc.toolpaths.length);
  const rowsOn = function* (setup: Setup, under: readonly Finished[] = []) {
    for (const r of yield* planTogether(jobsOn(setup), count, setup.cleared, setup.stock, m, under)) rows.set(r.toolpath!.id, r);
  };
  /** Suggestions for a face, planned as they will be cut: along with the toolpaths already there. Fills in what that clears. */
  const proposalsOn = function* (setup: Setup, under: readonly Finished[] = []) {
    const jobs = jobsOn(setup);
    const suggested = cuttingOrder([...own, ...through].filter((f) => f.side === setup.side && !taken.has(f.key)).map((f, i) => ({ ...proposalFor(f, m), id: String(i) }))).map(({ id: _id, ...spec }): Planned => {
      void _id;
      const f = on(byKey.get(spec.key)!, setup.side, setup.stock);
      return { spec, plan: (work, cleared) => planRow(doc, { ...setup, cleared }, f, null, spec, m, values, [], work) };
    });
    count.more(jobs.length + suggested.length);
    return (yield* planTogether([...jobs, ...suggested], count, setup.cleared, setup.stock, m, under)).slice(jobs.length);
  };
  /**
   * The first face's cuts as the second face has them: from the table up. One
   * that reaches past the tabs there has taken the wood they would hold on to.
   */
  const takenUnder = (done: Iterable<PlannedRow>, box: StockBox): Finished[] =>
    [...done]
      .filter((r) => r.side === first && r.tool && r.moves.length > 0)
      .map((r) => ({
        r: reachLow(r, m),
        moves: turnMoves(r.moves, turn).map((v) => ({ ...v, z: v.z >= box.bottom + m.tabHeight - 1e-4 ? box.bottom : box.top })),
      }));

  const more = doc.toolpaths.some((t) => t.enabled && sideOf(t) === second);
  const one = setupFor(first, sideBoxes(stock, full, turn)[first], more, []);
  yield* rowsOn(one);
  // Bill (12-27): the second face is its own setup. It is planned on the board as the model has it once
  // the first face is done (thinner when the first face is surfaced all over), whatever first-face
  // toolpaths are ticked. With Z zero on the table, a board whose surfacing was skipped stands higher,
  // so rapids stay above the full board.
  const surf = own.find((f) => f.kind === 'surface' && f.side === first);
  const asModel = sideBoxes(stock, full, turn, surf ? Math.min(one.stock.top, on(surf, first, one.stock).bottom) : one.stock.top);
  const thinner = full.top - full.bottom - (asModel[second].top - asModel[second].bottom);
  const nextBox = stock.zZero === 'bottom' && thinner > 1e-6 ? { ...asModel[second], safe: asModel[second].safe + thinner, woodTop: asModel[second].top + thinner } : asModel[second];
  const boxes = { ...asModel, [second]: nextBox } as Record<Side, StockBox>;
  const next = setupFor(second, nextBox, false, []);
  yield* rowsOn(next, takenUnder(rows.values(), next.stock));
  // Suggestions are worked out as if they were all accepted.
  const oneAfter = { ...one, cleared: [] };
  const proposals = yield* proposalsOn(oneAfter);
  proposals.push(...(yield* proposalsOn({ ...next, cleared: [] }, takenUnder([...rows.values(), ...proposals], nextBox))));

  let pinLength: number | null = null;
  if (two.pins) {
    // Only surfacing may pass over the pins.
    let lowest = boxes[second].top;
    for (const r of rows.values()) if (r.side === second && r.feature?.kind === 'surface') for (const v of r.moves) lowest = Math.min(lowest, v.z);
    pinLength = two.pins.into + lowest - boxes[second].bottom;
  }
  return {
    stock: { ...full, zero: boxes.top.zero },
    features: [...own, ...through],
    rows: sayPlugs(doc.toolpaths.map((t) => rows.get(t.id)!), byKey, doc),
    proposals,
    uncut,
    values,
    two: { first, turn, boxes, pins, pinLength },
  };
}

/** The shapes an inlay's toolpath, or its clearing, cuts. */
export function inlayShapes(doc: BilldDocument, t: Toolpath): readonly string[] | undefined {
  const id = t.inlay ?? doc.toolpaths.find((x) => x.id === t.clears)?.inlay;
  return doc.inlays?.find((n) => n.id === id)?.shapes;
}

/** The first thing that keeps either half of an inlay from being cut, or null. */
export const inlayProblem = (doc: BilldDocument, id: string): string | null => finish(inlaySteps(doc, id));

export function* inlaySteps(doc: BilldDocument, id: string): Generator<PlanStep, string | null> {
  for (const board of [workBoard(doc, id), plugBoard(doc, id)]) {
    if (!board) continue;
    const plan = yield* planSteps(openBoard(doc, board.id));
    if (typeof plan.stock === 'string') return `${board.name}: ${plan.stock}`;
    const bad = plan.rows.find((r) => r.error && r.toolpath?.enabled && (r.toolpath.inlay === id || plan.rows.some((v) => v.toolpath?.inlay === id && v.toolpath.id === r.toolpath!.clears)));
    if (bad) return `${bad.spec.name}: ${bad.error}`;
  }
  return null;
}

/** `carver` works out 3D toolpaths; the app passes one that does it in the background. */
export const planCam = (doc: BilldDocument, carver: Carver = carveNow): CamPlan => finish(planSteps(doc, carver));

/** The same, handing back control before each toolpath. */
export function* planSteps(doc: BilldDocument, carver: Carver = carveNow): Generator<PlanStep, CamPlan> {
  const whole = modelOnBoard(doc, camModel(doc));
  const stock = resolveStock(doc, whole);
  const uncut = uncutSteps(doc);
  if (typeof stock === 'string' || !doc.stock) return { stock, features: [], rows: [], proposals: [], uncut, values: camValues(doc, whole, null), two: null };
  if (doc.stock.twoSided) return yield* planTwoSided(doc, whole, stock, uncut, carver);
  uncut.push(...bottomCutsHere(doc));
  const m = doc.stock.material;
  const nested = !!doc.sheets && doc.sheets.count > 1;
  const model = modelOnSheet(doc, whole, stock);
  const features = recognize(doc, model, stock);
  const values = camValues(doc, whole, stock);
  yield { at: 0, of: doc.toolpaths.length, survey: { stock, features, rows: [], proposals: [], uncut, values, two: null } };
  const byKey = new Map(features.map((f) => [f.key, f]));
  // What the other sheets hold, so a toolpath with nothing to cut here isn't taken for a lost one.
  const everywhere = nested ? recognize(doc, whole, stock) : features;
  const others = new Map(everywhere.filter((f) => !byKey.has(f.key)).map((f) => [f.key, f]));
  const idle = (t: Toolpath | null, spec: ToolpathSpec, f: CamFeature | null): PlannedRow => ({ feature: f, toolpath: t, spec, tool: null, cut: null, moves: [], error: null, seconds: 0, through: f?.through ?? false, depth: f ? f.top - f.bottom : null, side: 'top', elsewhere: true });
  // Picked-shape toolpaths have no feature.
  const taken = new Set(doc.toolpaths.map((t) => t.key));
  const setup: Setup = { side: 'top', model, stock, turn: null, cleared: [], two: null };
  const ready = doc.toolpaths.map((t): Ready => ({ t, f: claim(byKey, taken, t), spec: resolveToolpath(doc, t, values) }));
  const models = carvedRows(doc, stock, ready, m, values, carver);
  const jobs = ready.map(({ t, f, spec }): Planned => {
    const as = (row: PlannedRow): Planned => ({ spec: row.spec, plan: () => row });
    // A cut-out turned off still has its tabs lifted over by its neighbours, so turning it off changes nothing else.
    if (!t.enabled && !nested && offCutOut(t, spec)) return { spec, off: unplanned(f, t, spec, 'top'), plan: (work, cleared) => planRow(doc, { ...setup, cleared }, f, t, spec, m, values, neighbours(doc, t), work) };
    if (!t.enabled || typeof spec === 'string') return as(unplanned(f, t, spec, 'top'));
    if (t.side === 'bottom') return as(unplanned(f, t, spec, 'bottom', 'It cuts the bottom, but the stock is set to one side'));
    if (isReliefOp(t.op)) {
      const on = doc.reliefs?.find((r) => r.id === t.carve?.relief);
      return as(nested && on && !boxesOverlap(reliefBox(on), stock) ? idle(t, spec, null) : models.get(t.id)!);
    }
    const follows = leaderOf(t) ? ready.find((r) => leads(r.t, t)) : undefined;
    if (nested) {
      // Clearing is wherever its V-carve is, and rest machining wherever its pocket is.
      const lead = follows ?? { t, f };
      const shapes = lead.t.shapes ?? inlayShapes(doc, lead.t);
      const away = lead.f || shapes ? undefined : featureFor(others, lead.t.key);
      if (away && (away.key === lead.t.key || !taken.has(away.key))) return as(idle(t, spec, away));
      const picked = shapes?.length ? pickedRegion(doc, shapes) : 'none';
      if (typeof picked !== 'string' && piecesOn(doc.sheets!, stock, picked).length === 0) return as(idle(t, spec, null));
    }
    if (t.clears) return { spec, plan: (_work, cleared) => planClearing(doc, { ...setup, cleared }, t, spec, follows, m, values) };
    if (t.rest) return { spec, plan: (work, cleared) => planRest(doc, { ...setup, cleared }, t, spec, follows, m, values, work) };
    const beside = neighbours(doc, t);
    return { spec, plan: (work, cleared) => planRow(doc, { ...setup, cleared }, f, t, spec, m, values, beside, work) };
  });
  const count = new Count(jobs.length);
  const rows = yield* planTogether(jobs, count, setup.cleared, stock, m);
  // Suggestions cover every sheet, so one OK sets up them all.
  const specs = cuttingOrder([...features, ...others.values()].filter((f) => !taken.has(f.key)).map((f, i) => ({ ...proposalFor(f, m), id: String(i) }))).map(({ id: _id, ...rest }) => {
    void _id;
    return rest;
  });
  // Suggestions are planned as they will be cut: along with the toolpaths already there.
  const suggested = specs.map((spec): Planned => {
    const f = byKey.get(spec.key);
    return { spec, plan: (work, cleared) => (f ? planRow(doc, { ...setup, cleared }, f, null, spec, m, values, [], work) : idle(null, spec, others.get(spec.key)!)) };
  });
  let proposals: PlannedRow[] = [];
  if (suggested.length) {
    count.more(jobs.length + suggested.length);
    proposals = (yield* planTogether([...jobs, ...suggested], count, [], stock, m)).slice(jobs.length);
  }
  return { stock, features, rows: sayPlugs(rows, byKey, doc), proposals, uncut, values, two: null };
}

/** Total estimated time of the accepted toolpaths. */
export function totalSeconds(plan: CamPlan): number {
  return plan.rows.reduce((s, r) => s + r.seconds, 0);
}

export function formatTime(seconds: number): string {
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${m}:${String(ss).padStart(2, '0')}`;
}

/**
 * Depths for picked shapes, read from the model: when the shapes are what a
 * Cut or Extrude made, the depths are written as equations on that step
 * (Pocket1.depth, Stock.thickness) so they follow later changes.
 */
export function depthsForShapes(doc: BilldDocument, plan: CamPlan, keys: readonly string[], side: Side = 'top'): Partial<Toolpath> | null {
  const stock = boxOf(plan, side);
  const picked = shapesRegion(doc, keys);
  if (typeof stock === 'string' || !picked || keys.length === 0) return null;
  const turned = plan.two ? turnPaths(picked, plan.two.turn) : picked;
  const a = areaMm2(picked);
  const f = plan.features.find((x) => {
    if (x.kind === 'pins' || (x.side && x.side !== side && !x.through)) return false;
    // Holes and outlines are listed as seen from the top whichever face cuts them.
    const region = side === 'bottom' && !x.through ? turned : picked;
    const diff = areaMm2(xor(x.region, region, FillRule.NonZero));
    return diff < Math.max(1, a * 0.005);
  });
  if (!f) return null;
  const step = doc.steps.find((s) => f.stepIds.includes(s.id));
  const start = stock.top - f.top;
  const cut = f.top - f.bottom;
  const n = step && step.kind !== 'extrude' ? step.name.replace(/\s+/g, '') : null;
  /** The first equation that gives `want` now; a name equations can't read gives none. */
  const follow = (want: number, ...exprs: string[]) =>
    exprs.find((e) => {
      const v = evalLength(e, doc.units, plan.values);
      return typeof v === 'number' && Math.abs(v - want) < 1e-6;
    });
  const out: Record<string, unknown> = {};
  // A through-cut goes from the stock top to its bottom.
  if (f.through) {
    const full = plan.stock as StockBox;
    // A board already surfaced on the other face is thinner than the stock.
    if (stock.bottom > full.bottom + 1e-6) out.cutDepth = stock.top - stock.bottom;
    else out.cutDepthExpr = 'Stock.thickness';
    return out as Partial<Toolpath>;
  }
  // With extra stock on top, the pocket's own depth stops short: go down to its floor.
  const cutExpr = n ? follow(cut, `${n}.depth`, `Stock.top - ${n}.bottom`) : undefined;
  if (cutExpr) out.cutDepthExpr = cutExpr;
  else out.cutDepth = cut;
  if (start > 1e-6) {
    const startExpr = n ? follow(start, side === 'bottom' ? `${n}.bottom - Stock.bottom` : `Stock.top - ${n}.top`) : undefined;
    if (startExpr) out.startDepthExpr = startExpr;
    else out.startDepth = start;
  }
  return out as Partial<Toolpath>;
}
