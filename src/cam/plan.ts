// Smart CAM, part 2: turn what recognize.ts found into toolpaths. Accepted
// toolpaths keep their settings; features with no toolpath yet come back as
// proposals waiting for OK. Nothing here is stored: it is worked out from the
// document every time, so it never drifts from the model.

import type { BilldDocument, BuildStep, Material, Tool, ToolCut, Toolpath } from '../core/model';
import type { ToolpathSpec } from '../core/camCommands';
import { bitFor, clearingFor, cuttingOrder } from '../core/camCommands';
import { FillRule, xor, type Paths64 } from 'clipper2-ts';
import { evalLength, type NameLookup } from '../core/expr';
import type { BuiltModel } from '../core/solid';
import { MIN_AREA, SCALE, areaMm2, centre, meet, minus, offset, pieces, sweptByLoops, unite } from './clip';
import { MoveList, moveSeconds, type Move } from './moves';
import { pocket, type CutParams } from './pocket';
import { profile, profileLoops, type TabPlan, type Tabs } from './profile';
import { OPS_FOR, camModel, recognize, uncutSteps, type CamFeature } from './recognize';
import { boardSpans, boardUnder, modelOnBoard } from './boards';
import { modelOnSheet, piecesOn, shapesRegion } from './sheets';
import { floorStep } from './inlay';
import { openBoard } from '../core/boardCommands';
import { plugBoard, workBoard } from '../core/inlayCommands';
import { inlayTarget, plugOnce, moved, type InlayHalf } from './inlayPlan';
import { resolveStock, type StockBox } from './stock';
import { vcarve, wallSlope, type VCarveJob, type VCarveResult } from './vcarve';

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
  readonly spec: ToolpathSpec;
  readonly tool: Tool | null;
  readonly cut: ResolvedCut | null;
  readonly moves: readonly Move[];
  readonly error: string | null;
  /** Estimated cutting time. */
  readonly seconds: number;
  /** Goes all the way through the stock, so tabs make sense. */
  readonly through: boolean;
  /** How deep it cuts, mm; null when that can't be worked out. */
  readonly depth: number | null;
  /** Nested jobs: it has nothing to cut on the active sheet, only on others. */
  readonly elsewhere?: boolean;
  /** Clearing for an inlay with no floor wide enough for its bit: the V-bit does it all. */
  readonly nothing?: boolean;
}

export interface CamPlan {
  readonly stock: StockBox | string;
  readonly features: readonly CamFeature[];
  /** Accepted toolpaths, in cutting order. */
  readonly rows: readonly PlannedRow[];
  /** Features with no toolpath yet. */
  readonly proposals: readonly PlannedRow[];
  /** Steps this stage can't cut (carves). */
  readonly uncut: readonly BuildStep[];
  /** Named values for equations (see camValues). */
  readonly values: NameLookup;
}

/** Rapid speed used for time estimates, mm/min (about 200 in/min). */
const RAPID = 5000;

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

export function proposalFor(f: CamFeature, m: Material): ToolpathSpec {
  const op = OPS_FOR[f.kind][0]!;
  return {
    key: f.key,
    name: f.name,
    op,
    toolId: bitFor(op, m),
    direction: 'climb',
    tabs: op === 'pocket' ? 0 : defaultTabs(f, m),
    enabled: true,
  };
}

/** A V-carve only steps over on a flat floor. */
export const needsStepover = (t: Pick<ToolpathSpec, 'op' | 'cutDepth' | 'cutDepthExpr' | 'inlay'>): boolean => t.op === 'pocket' || (t.op === 'vcarve' && (t.inlay !== undefined || t.cutDepth !== undefined || t.cutDepthExpr !== undefined));

export function resolveCut(spec: ToolpathSpec, m: Material): { tool: Tool; cut: ResolvedCut } | string {
  const tool = m.tools.find((t) => t.id === spec.toolId);
  if (!tool) return 'Its bit is not in the material’s list';
  if (spec.op === 'vcarve' ? tool.type !== 'vbit' : tool.type !== 'flat') return spec.op === 'vcarve' ? 'Pick a V-bit' : `${tool.name} can’t cut this yet`;
  if (tool.type === 'vbit' && !tool.angle) return `Enter the angle of ${tool.name}`;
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
 * Named values equations can use: each step's depth, top and bottom
 * (Pocket1.depth, Pocket1.top; plain Pocket1 is its depth) and the stock's
 * thickness, top and bottom. Heights are above the sketch, mm.
 */
export function camValues(doc: BilldDocument, model: BuiltModel, stock: StockBox | null): NameLookup {
  const map = new Map<string, number>();
  doc.steps.forEach((s, i) => {
    const r = model.steps[i];
    if (!r || r.top === null || r.bottom === null) return;
    const n = s.name.replace(/\s+/g, '').toLowerCase();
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
  return (name) => map.get(name);
}

/** Is all of an area on the board that is open? Always so in a job with just the one stock. */
function onOpenBoard(doc: BilldDocument, area: Paths64): boolean {
  if (!doc.boards) return true;
  const spans = boardSpans(doc);
  const open = doc.boards.find((b) => b.setup === null)!.id;
  return pieces(area).every((p) => boardUnder(spans, p) === open);
}

/** The area and heights a toolpath cuts, from its feature or picked shapes, with its own depths. */
function targetOf(doc: BilldDocument, feature: CamFeature | null, spec: ToolpathSpec, stock: StockBox, values: NameLookup): Target | string {
  let region: Paths64;
  let top: number;
  let bottom: number | null;
  if (spec.inlay) {
    const half = inlayTarget(doc, spec, stock);
    if (typeof half === 'string') return half;
    if (half.part === 'pocket') {
      if (!onOpenBoard(doc, half.region)) return 'A picked shape isn’t on this stock';
      if (doc.sheets && doc.sheets.count > 1) return { ...half, region: piecesOn(doc.sheets, stock, half.region).flat(), inlay: half };
    }
    return { ...half, inlay: half };
  }
  if (spec.shapes) {
    if (spec.shapes.length === 0) return 'Pick the shapes to cut';
    const r = shapesRegion(doc, spec.shapes);
    if (!r) return 'A picked shape is gone from the sketch';
    if (!onOpenBoard(doc, r)) return 'A picked shape isn’t on this stock';
    region = doc.sheets && doc.sheets.count > 1 ? piecesOn(doc.sheets, stock, r).flat() : r;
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
  if (bottom < stock.bottom - 1e-6) return 'It cuts deeper than the stock';
  if (top - bottom < 1e-6) return 'Nothing to cut between start and cut depth';
  return { region, top, bottom, through: bottom <= stock.bottom + 1e-6 };
}

/** True when the area swept between `top` and `bottom` overlaps material the finished model keeps there. */
function cutsIntoModel(model: BuiltModel, swept: Paths64, top: number, bottom: number): boolean {
  let keep: Paths64 = [];
  for (const sl of model.slabs) if (sl.z1 > bottom + 1e-4 && sl.z0 < top - 1e-4) keep = unite(keep, sl.paths as Paths64);
  if (keep.length === 0) return false;
  // A hair of slack for curves turned into short lines.
  return areaMm2(meet(swept, offset(keep, -0.05))) > 0.05;
}

/** Cuts each separate area, going to the nearest one left each time. */
function inTurn(areas: readonly Paths64[], list: MoveList, cut: (area: Paths64) => string | null): string | null {
  const left = areas.map((area) => ({ area, at: centre(area) }));
  while (left.length) {
    const from = Number.isNaN(list.x) ? left[0]!.at : [list.x, list.y];
    let next = 0;
    left.forEach((_, i) => {
      const d = (k: number) => Math.hypot(left[k]!.at[0] - from[0]!, left[k]!.at[1] - from[1]!);
      if (d(i) < d(next)) next = i;
    });
    const error = cut(left.splice(next, 1)[0]!.area);
    if (error) return error;
  }
  return null;
}

/**
 * Parts cut out by other toolpaths made from picked shapes. There may be no
 * model to say what has to stay, so an outside profile must keep off them. A
 * shape inside another isn't a neighbour: that is a raised part on a board.
 */
function neighbours(doc: BilldDocument, t: Toolpath): Paths64 {
  const cutOut = (x: Toolpath) => x.enabled && x.op === 'profileOutside' && x.shapes !== undefined;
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

/** Areas earlier toolpaths cleared, and how deep. */
type Cleared = { area: Paths64; floor: number }[];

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
function millParams(spec: ToolpathSpec, tool: Tool, cut: ResolvedCut, stock: StockBox): CutParams {
  // Nothing above the stock top is wood; below it nothing is assumed cleared by other toolpaths.
  return { r: tool.diameter / 2, stepover: cut.stepover * tool.diameter, stepdown: cut.stepdown, climb: spec.direction === 'climb', clear: stock.top, ramp: spec.plungeStraight ? null : { angle: spec.rampAngle } };
}

/** V-carve the area: to its outline at the start depth, and no deeper than the cut depth when one is set. */
function carveTarget(target: Target, spec: ToolpathSpec, tool: Tool, cut: ResolvedCut, stock: StockBox, cleared: Cleared, clearing: CutParams | null): VCarveResult | string {
  const { region, top, bottom } = target;
  const angle = tool.angle!;
  let materialTop = stock.top;
  if (top < stock.top - 1e-6 && clearedTo(region, top, cleared)) {
    // Down in a cleared pocket the bit widens above the start depth, and needs that room too.
    if (!clearedTo(offset(region, (stock.top - top) * wallSlope(angle)), top, cleared)) return 'The V-bit would hit the wall above the start depth';
    materialTop = top;
  }
  const step = cut.stepover * tool.diameter;
  const r = carveOnce({
    region,
    top,
    materialTop,
    flatDepth: bottom === null ? null : top - bottom,
    cut: { bit: { angle, diameter: tool.diameter }, stepdown: cut.stepdown, stepover: target.inlay ? floorStep(angle, step, target.inlay.inlay.glueGap) : step, climb: spec.direction === 'climb' },
    clearing,
    safe: stock.safe,
  });
  return typeof r !== 'string' && r.bottom < stock.bottom - 1e-6 ? 'It cuts deeper than the stock' : r;
}

function planVCarve(doc: BilldDocument, target: Target, toolpath: Toolpath | null, spec: ToolpathSpec, tool: Tool, cut: ResolvedCut, m: Material, stock: StockBox, cleared: Cleared): Pick<PlannedRow, 'error'> & Partial<PlannedRow> {
  const { top } = target;
  // With its clearing turned off, or not ready to cut, the V-bit does the whole floor.
  const c = toolpath && clearingFor(doc.toolpaths, toolpath.id);
  const mill = c?.enabled ? resolveCut(c, m) : null;
  const r = carveTarget(target, spec, tool, cut, stock, cleared, mill && typeof mill !== 'string' ? millParams(c!, mill.tool, mill.cut, stock) : null);
  if (typeof r === 'string') return { error: r };
  return { error: null, moves: r.carve, depth: top - r.bottom, seconds: moveSeconds(r.carve, { feed: cut.feed, plunge: cut.plunge, rapid: RAPID }) };
}

/** The plug of a V-carved inlay, moved from the art to its own stock. */
function planPlug(doc: BilldDocument, half: InlayHalf, toolpath: Toolpath | null, spec: ToolpathSpec, tool: Tool, cut: ResolvedCut, m: Material, stock: StockBox): Pick<PlannedRow, 'error'> & Partial<PlannedRow> {
  const c = toolpath && clearingFor(doc.toolpaths, toolpath.id);
  const mill = c?.enabled ? resolveCut(c, m) : null;
  const r = plugTarget(half, spec, tool, cut, stock, mill && typeof mill !== 'string' ? millParams(c!, mill.tool, mill.cut, stock) : null);
  if (typeof r === 'string') return { error: r };
  const moves = moved(r.carve, half.shift);
  return { error: null, moves, depth: stock.top - r.bottom, seconds: moveSeconds(moves, { feed: cut.feed, plunge: cut.plunge, rapid: RAPID }) };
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

/** The end mill's share of a V-carve: its flat floor, worked out together with the V-carve so the two always match. */
function planClearing(doc: BilldDocument, features: ReadonlyMap<string, CamFeature>, toolpath: Toolpath, m: Material, stock: StockBox, values: NameLookup, cleared: Cleared): PlannedRow {
  const none = { feature: null, toolpath, spec: toolpath, tool: null, cut: null, moves: [] as Move[], seconds: 0, through: false, depth: null };
  const at = doc.toolpaths.findIndex((t) => t.id === toolpath.clears && t.op === 'vcarve');
  const carve = doc.toolpaths[at];
  if (!carve) return { ...none, error: 'The V-carve it clears is gone' };
  if (carve.enabled && at < doc.toolpaths.indexOf(toolpath)) return { ...none, error: `Move it above ${carve.name}` };
  const target = targetOf(doc, features.get(carve.key) ?? null, carve, stock, values);
  if (typeof target === 'string') return { ...none, error: `${carve.name}: ${target}` };
  if (target.bottom === null) return { ...none, error: `Enter a flat depth for ${carve.name}` };
  const vbit = resolveCut(carve, m);
  if (typeof vbit === 'string') return { ...none, error: `${carve.name}: ${vbit}` };
  const mill = resolveCut(toolpath, m);
  if (typeof mill === 'string') return { ...none, error: mill };
  const { tool, cut } = mill;
  const row = { ...none, tool, cut, depth: target.top - target.bottom };
  const params = millParams(toolpath, tool, cut, stock);
  if (target.inlay?.part === 'plug') {
    const plug = plugTarget(target.inlay, carve, vbit.tool, vbit.cut, stock, params);
    if (typeof plug === 'string') return { ...row, error: `${carve.name}: ${plug}` };
    const moves = moved(plug.clear, target.inlay.shift);
    return { ...row, moves, error: null, ...(moves.length ? {} : { nothing: true }), seconds: moveSeconds(moves, { feed: cut.feed, plunge: cut.plunge, rapid: RAPID }) };
  }
  const r = carveTarget(target, carve, vbit.tool, vbit.cut, stock, cleared, params);
  if (typeof r === 'string') return { ...row, error: `${carve.name}: ${r}` };
  // An inlay keeps its clearing while the art changes: where the bit doesn't fit, the V-bit does the floor.
  if (r.clear.length === 0 && carve.inlay) return { ...row, error: null, nothing: true };
  if (r.clear.length === 0) return { ...row, error: 'The bit is too big to fit' };
  cleared.push({ area: r.milled, floor: target.bottom });
  return { ...row, moves: r.clear, error: null, seconds: moveSeconds(r.clear, { feed: cut.feed, plunge: cut.plunge, rapid: RAPID }) };
}

function planRow(doc: BilldDocument, model: BuiltModel, feature: CamFeature | null, toolpath: Toolpath | null, spec: ToolpathSpec, m: Material, stock: StockBox, values: NameLookup, cleared: Cleared, beside: Paths64 = []): PlannedRow {
  const target = targetOf(doc, feature, spec, stock, values);
  const known = typeof target === 'string' ? { through: false, depth: null } : { through: target.through, depth: target.bottom === null ? null : target.top - target.bottom };
  const empty = { feature, toolpath, spec, moves: [] as Move[], seconds: 0, ...known };
  if (typeof target === 'string') return { ...empty, tool: null, cut: null, error: target };
  const r = resolveCut(spec, m);
  if (typeof r === 'string') return { ...empty, tool: null, cut: null, error: r };
  const { tool, cut } = r;
  if (feature && !spec.shapes && !OPS_FOR[feature.kind].includes(spec.op)) return { ...empty, tool, cut, error: 'That operation doesn’t fit this feature' };
  if (spec.op === 'vcarve' && target.inlay?.part === 'plug') return { ...empty, tool, cut, ...planPlug(doc, target.inlay, toolpath, spec, tool, cut, m, stock) };
  if (spec.op === 'vcarve') return { ...empty, tool, cut, ...planVCarve(doc, target, toolpath, spec, tool, cut, m, stock, cleared) };
  const { region: line, top, bottom: depthBottom, through } = target;
  if (depthBottom === null) return { ...empty, tool, cut, error: 'Enter the cut depth' };
  const leaveSides = spec.leaveSides ?? 0;
  const leaveBottom = spec.leaveBottom ?? 0;
  // Material to leave moves the wall off the line (into the waste when
  // negative) and the floor off the cut depth.
  const sideSign = spec.op === 'profileOutside' ? 1 : -1;
  const region = leaveSides !== 0 ? offset(line, sideSign * leaveSides) : line;
  const bottom = depthBottom + leaveBottom;
  if (bottom >= top - 1e-6) return { ...empty, tool, cut, error: 'Material to leave on the bottom is as deep as the cut' };
  if (areaMm2(region) < 1e-6) return { ...empty, tool, cut, error: 'Material to leave on the sides closes up the shape' };
  const radius = tool.diameter / 2;
  const climb = spec.direction === 'climb';
  const p = millParams(spec, tool, cut, stock);
  const bf = spec.op === 'pocket' ? spec.bottomFinish : undefined;
  const sf = spec.sideFinish;
  if (bf && bf.stepover === undefined) return { ...empty, tool, cut, error: 'Enter the bottom finish stepover' };
  if (sf && sf.step === undefined) return { ...empty, tool, cut, error: 'Enter the side finish step' };
  const sideLeave = sf ? sf.passes * sf.step! : 0;
  const floorLeave = bf ? Math.min(bf.leave, top - bottom) : 0;
  const list = new MoveList(stock.safe);
  // Tabs stand on the stock bottom, also when the cut goes into the spoilboard.
  const tabs = through && spec.op !== 'pocket' && spec.tabs > 0 ? { count: spec.tabs, width: m.tabWidth, height: m.tabHeight + Math.max(0, stock.bottom - bottom) } : null;
  const side = spec.op === 'profileOutside' ? 'outside' : 'inside';
  const areas = pieces(region);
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
    return out;
  };
  const swept = sweptOf(region);
  // An overcut asked for with negative material to leave is allowed; the
  // check is on what the toolpath would cut without it.
  const sweptAsDrawn = leaveSides < 0 ? sweptOf(line) : swept;
  // What the bit really reaches: a pocket's sharp inside corners keep their wood.
  const reached = spec.op === 'pocket' ? offset(offset(region, -radius), radius) : swept;
  // Wood still standing above the start depth: the bit has to go through it
  // anyway, so it's cut in passes from the stock top, unless earlier toolpaths
  // already cleared this whole area down to the start.
  let from = top;
  if (top < stock.top - 1e-6 && !clearedTo(reached, top, cleared)) from = stock.top;
  // Separate areas are finished one at a time, nearest next, instead of hopping between them on every pass.
  const cutWith = (region: Paths64, tabs: Tabs | null, list: MoveList): string | null => {
    const tabPlan: TabPlan = { centres: [], starts: [], span: 0 };
    let error: string | null;
    // Roughing leaves the finish allowances on the walls and floor.
    if (spec.op === 'pocket') {
      const rough = sideLeave > 0 ? offset(region, -sideLeave) : region;
      // Roughing also runs when only the wood above the start is left to step down through.
      const roughs = floorLeave < top - bottom - 1e-9 || from > top + 1e-9;
      error = roughs ? pocket(rough, from, bottom + floorLeave, p, list) : null;
      // Floor passes share the allowance; with none left they run again at the floor.
      const levels = Array.from({ length: bf?.passes ?? 0 }, (_, i) => bottom + (floorLeave * (bf!.passes - 1 - i)) / bf!.passes);
      if (!error && bf) error = pocket(rough, bottom + floorLeave, bottom, { ...p, stepover: bf.stepover! * tool.diameter, clear: roughs ? bottom + floorLeave : stock.top }, list, levels);
    } else error = profile(region, from, bottom, side, { ...p, r: radius + sideLeave }, tabs, list, tabPlan);
    // Then the walls, one step at a time, ending exactly on the line.
    for (let k = 1; !error && sf && k <= sf.passes; k++) {
      const left = sideLeave - k * sf.step!;
      const fp = { ...p, r: radius + Math.max(0, left), climb: sf.reverse ? !climb : climb, stepdown: sf.depth ?? p.stepdown };
      error = profile(region, from, bottom, side, fp, tabs, list, tabPlan);
    }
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
    const failed = asManyTabs(0, (t, l) => profile([hole], from, bottom, 'inside', p, t, l));
    if (failed) return { ...empty, tool, cut, error: failed };
  }
  const error = areas.length > 1 ? inTurn(areas, list, cutPiece) : cutPiece(region);
  if (error) return { ...empty, tool, cut, error };
  // Parts closer together than the bit would be cut around as one, and never come apart.
  if (spec.op === 'profileOutside' && areas.length > 1 && pieces(offset(region, radius + sideLeave)).length < areas.length) return { ...empty, tool, cut, error: 'The bit doesn’t fit between the parts' };
  if (target.inlay?.holes.length) {
    const loops = target.inlay.holes.map((h) => offset([h], -radius)).flat();
    if (areaMm2(meet(sweptByLoops(loops, radius), offset(region, -0.05))) > 0.05) return { ...empty, tool, cut, error: 'The bit doesn’t fit between the parts' };
  }
  // An inlay is meant to go into the part it is on.
  if (!target.inlay && cutsIntoModel(model, sweptAsDrawn, top, Math.max(bottom, depthBottom)) || areaMm2(meet(sweptAsDrawn, offset(beside, -0.05))) > 0.05) return { ...empty, tool, cut, error: 'The bit would cut into the part next to it' };
  cleared.push({ area: reached, floor: bottom });
  const seconds = moveSeconds(list.moves, { feed: cut.feed, plunge: cut.plunge, rapid: RAPID });
  return { feature, toolpath, spec, tool, cut, moves: list.moves, error: null, seconds, ...known };
}

/** The shapes an inlay's toolpath, or its clearing, cuts. */
export function inlayShapes(doc: BilldDocument, t: Toolpath): readonly string[] | undefined {
  const id = t.inlay ?? doc.toolpaths.find((x) => x.id === t.clears)?.inlay;
  return doc.inlays?.find((n) => n.id === id)?.shapes;
}

/** The first thing that keeps either half of an inlay from being cut, or null. */
export function inlayProblem(doc: BilldDocument, id: string): string | null {
  for (const board of [workBoard(doc, id), plugBoard(doc, id)]) {
    if (!board) continue;
    const plan = planCam(openBoard(doc, board.id));
    if (typeof plan.stock === 'string') return `${board.name}: ${plan.stock}`;
    const bad = plan.rows.find((r) => r.error && r.toolpath?.enabled && (r.toolpath.inlay === id || plan.rows.some((v) => v.toolpath?.inlay === id && v.toolpath.id === r.toolpath!.clears)));
    if (bad) return `${bad.spec.name}: ${bad.error}`;
  }
  return null;
}

export function planCam(doc: BilldDocument): CamPlan {
  const whole = modelOnBoard(doc, camModel(doc));
  const stock = resolveStock(doc, whole);
  const uncut = uncutSteps(doc);
  if (typeof stock === 'string' || !doc.stock) return { stock, features: [], rows: [], proposals: [], uncut, values: camValues(doc, whole, null) };
  const m = doc.stock.material;
  const nested = !!doc.sheets && doc.sheets.count > 1;
  const model = modelOnSheet(doc, whole, stock);
  const features = recognize(doc, model, stock);
  const values = camValues(doc, whole, stock);
  const byKey = new Map(features.map((f) => [f.key, f]));
  // What the other sheets hold, so a toolpath with nothing to cut here isn't taken for a lost one.
  const everywhere = nested ? recognize(doc, whole, stock) : features;
  const others = new Map(everywhere.filter((f) => !byKey.has(f.key)).map((f) => [f.key, f]));
  const idle = (t: Toolpath | null, spec: ToolpathSpec, f: CamFeature | null): PlannedRow => ({ feature: f, toolpath: t, spec, tool: null, cut: null, moves: [], error: null, seconds: 0, through: f?.through ?? false, depth: f ? f.top - f.bottom : null, elsewhere: true });
  // Picked-shape toolpaths have no feature.
  const cleared: Cleared = [];
  const rows = doc.toolpaths.map((t) => {
    const f = t.shapes || t.clears ? null : byKey.get(t.key) ?? null;
    if (!t.enabled) return { feature: f, toolpath: t, spec: t, tool: null, cut: null, moves: [], error: null, seconds: 0, through: false, depth: null };
    if (nested) {
      if (!t.shapes && others.has(t.key)) return idle(t, t, others.get(t.key)!);
      const keys = t.shapes ?? inlayShapes(doc, t);
      const picked = keys?.length ? shapesRegion(doc, keys) : null;
      if (picked && onOpenBoard(doc, picked) && piecesOn(doc.sheets!, stock, picked).length === 0) return idle(t, t, null);
    }
    if (t.clears) return planClearing(doc, byKey, t, m, stock, values, cleared);
    return planRow(doc, model, f, t, t, m, stock, values, cleared, neighbours(doc, t));
  });
  const taken = new Set(doc.toolpaths.map((t) => t.key));
  const clearedBySuggestions: Cleared = [...cleared];
  // Suggestions cover every sheet, so one OK sets up them all.
  const proposals = cuttingOrder(
    [...features, ...others.values()].filter((f) => !taken.has(f.key)).map((f, i) => ({ ...proposalFor(f, m), id: String(i) })),
  ).map((spec) => {
    const { id: _id, ...rest } = spec;
    void _id;
    const f = byKey.get(rest.key);
    if (!f) return idle(null, rest, others.get(rest.key)!);
    return planRow(doc, model, f, null, rest, m, stock, values, clearedBySuggestions);
  });
  return { stock, features, rows, proposals, uncut, values };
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
export function depthsForShapes(doc: BilldDocument, plan: CamPlan, keys: readonly string[]): Partial<Toolpath> | null {
  const stock = plan.stock;
  const region = shapesRegion(doc, keys);
  if (typeof stock === 'string' || !region || keys.length === 0) return null;
  const a = areaMm2(region);
  const f = plan.features.find((x) => {
    const diff = areaMm2(xor(x.region, region, FillRule.NonZero));
    return diff < Math.max(1, a * 0.005);
  });
  if (!f) return null;
  const step = doc.steps.find((s) => f.stepIds.includes(s.id));
  const n = step?.name.replace(/\s+/g, '');
  const start = stock.top - f.top;
  const out: Record<string, unknown> = {};
  // A through-cut goes from the stock top to its bottom.
  if (f.through) {
    out.cutDepthExpr = 'Stock.thickness';
    return out as Partial<Toolpath>;
  }
  if (n && step!.kind !== 'extrude') out.cutDepthExpr = `${n}.depth`;
  else out.cutDepth = f.top - f.bottom;
  if (start > 1e-6) {
    if (n && step!.kind !== 'extrude') out.startDepthExpr = `Stock.top - ${n}.top`;
    else out.startDepth = start;
  }
  return out as Partial<Toolpath>;
}
