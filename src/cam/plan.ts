// Smart CAM, part 2: turn what recognize.ts found into toolpaths. Accepted
// toolpaths keep their settings; features with no toolpath yet come back as
// proposals waiting for OK. Nothing here is stored: it is worked out from the
// document every time, so it never drifts from the model.

import type { BilldDocument, BuildStep, Material, Tool, ToolCut, Toolpath } from '../core/model';
import type { ToolpathSpec } from '../core/camCommands';
import { bitFor, clearingFor, cuttingOrder } from '../core/camCommands';
import { FillRule, union, xor, type Paths64 } from 'clipper2-ts';
import { findLoops } from '../core/regions';
import { evalLength, type NameLookup } from '../core/expr';
import type { BuiltModel } from '../core/solid';
import { SCALE, areaMm2, meet, minus, offset, sweptByLoops, unite } from './clip';
import { MoveList, moveSeconds, type Move } from './moves';
import { pocket, type CutParams } from './pocket';
import { profile, profileLoops, type TabPlan } from './profile';
import { OPS_FOR, camModel, recognize, uncutSteps, type CamFeature } from './recognize';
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

function perimeter(f: CamFeature): number {
  const path = f.region[0] ?? [];
  let L = 0;
  for (let i = 0; i < path.length; i++) {
    const a = path[i]!;
    const b = path[(i + 1) % path.length]!;
    L += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return L / SCALE;
}

/** Tabs a new through-cut starts with: about one every 80 mm, 2 to 8; none on small holes. */
export function defaultTabs(f: CamFeature): number {
  if (!f.through) return 0;
  const L = perimeter(f);
  if (f.kind === 'hole' && L < 100) return 0;
  return Math.min(8, Math.max(2, Math.round(L / 80)));
}

export function proposalFor(f: CamFeature, m: Material): ToolpathSpec {
  const op = OPS_FOR[f.kind][0]!;
  return {
    key: f.key,
    name: f.name,
    op,
    toolId: bitFor(op, m),
    direction: 'climb',
    tabs: op === 'pocket' ? 0 : defaultTabs(f),
    enabled: true,
  };
}

/** A V-carve only steps over on a flat floor. */
export const needsStepover = (t: Pick<ToolpathSpec, 'op' | 'cutDepth' | 'cutDepthExpr'>): boolean => t.op === 'pocket' || (t.op === 'vcarve' && (t.cutDepth !== undefined || t.cutDepthExpr !== undefined));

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

/** The area and heights a toolpath cuts, from its feature or picked shapes, with its own depths. */
function targetOf(doc: BilldDocument, feature: CamFeature | null, spec: ToolpathSpec, stock: StockBox, values: NameLookup): Target | string {
  let region: Paths64;
  let top: number;
  let bottom: number | null;
  if (spec.shapes) {
    if (spec.shapes.length === 0) return 'Pick the shapes to cut';
    const r = shapesRegion(doc, spec.shapes);
    if (!r) return 'A picked shape is gone from the sketch';
    region = r;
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
  const r = carveOnce({
    region,
    top,
    materialTop,
    flatDepth: bottom === null ? null : top - bottom,
    cut: { bit: { angle, diameter: tool.diameter }, stepdown: cut.stepdown, stepover: cut.stepover * tool.diameter, climb: spec.direction === 'climb' },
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
  const r = carveTarget(target, carve, vbit.tool, vbit.cut, stock, cleared, millParams(toolpath, tool, cut, stock));
  if (typeof r === 'string') return { ...row, error: `${carve.name}: ${r}` };
  if (r.clear.length === 0) return { ...row, error: 'The bit is too big to fit' };
  cleared.push({ area: r.milled, floor: target.bottom });
  return { ...row, moves: r.clear, error: null, seconds: moveSeconds(r.clear, { feed: cut.feed, plunge: cut.plunge, rapid: RAPID }) };
}

function planRow(doc: BilldDocument, model: BuiltModel, feature: CamFeature | null, toolpath: Toolpath | null, spec: ToolpathSpec, m: Material, stock: StockBox, values: NameLookup, cleared: Cleared): PlannedRow {
  const target = targetOf(doc, feature, spec, stock, values);
  const known = typeof target === 'string' ? { through: false, depth: null } : { through: target.through, depth: target.bottom === null ? null : target.top - target.bottom };
  const empty = { feature, toolpath, spec, moves: [] as Move[], seconds: 0, ...known };
  if (typeof target === 'string') return { ...empty, tool: null, cut: null, error: target };
  const r = resolveCut(spec, m);
  if (typeof r === 'string') return { ...empty, tool: null, cut: null, error: r };
  const { tool, cut } = r;
  if (feature && !spec.shapes && !OPS_FOR[feature.kind].includes(spec.op)) return { ...empty, tool, cut, error: 'That operation doesn’t fit this feature' };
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
  const tabPlan: TabPlan = { centres: [], starts: [], span: 0 };
  // Never cut into what the model keeps: a neighbouring part closer than the
  // bit, or a part standing inside a hole.
  const sweptOf = (reg: Paths64): Paths64 => {
    if (spec.op === 'pocket') return reg;
    const toPaths = (ls: readonly (readonly (readonly [number, number])[])[]) => ls.map((l) => l.map(([x, y]) => ({ x: Math.round(x * SCALE), y: Math.round(y * SCALE) })));
    let out: Paths64 = [];
    for (const r of new Set([radius, radius + sideLeave])) {
      const loops = profileLoops(reg, side, { ...p, r });
      if (typeof loops !== 'string') out = unite(out, sweptByLoops(toPaths(loops), radius));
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
  if (error) return { ...empty, tool, cut, error };
  if (cutsIntoModel(model, sweptAsDrawn, top, Math.max(bottom, depthBottom))) return { ...empty, tool, cut, error: 'The bit would cut into the part next to it' };
  cleared.push({ area: reached, floor: bottom });
  const seconds = moveSeconds(list.moves, { feed: cut.feed, plunge: cut.plunge, rapid: RAPID });
  return { feature, toolpath, spec, tool, cut, moves: list.moves, error: null, seconds, ...known };
}

export function planCam(doc: BilldDocument): CamPlan {
  const model = camModel(doc);
  const stock = resolveStock(doc, model);
  const uncut = uncutSteps(doc);
  if (typeof stock === 'string' || !doc.stock) return { stock, features: [], rows: [], proposals: [], uncut, values: camValues(doc, model, null) };
  const m = doc.stock.material;
  const features = recognize(doc, model, stock);
  const values = camValues(doc, model, stock);
  const byKey = new Map(features.map((f) => [f.key, f]));
  // Picked-shape toolpaths have no feature.
  const cleared: Cleared = [];
  const rows = doc.toolpaths.map((t) => {
    const f = t.shapes || t.clears ? null : byKey.get(t.key) ?? null;
    if (!t.enabled) return { feature: f, toolpath: t, spec: t, tool: null, cut: null, moves: [], error: null, seconds: 0, through: false, depth: null };
    if (t.clears) return planClearing(doc, byKey, t, m, stock, values, cleared);
    return planRow(doc, model, f, t, t, m, stock, values, cleared);
  });
  const taken = new Set(doc.toolpaths.map((t) => t.key));
  const clearedBySuggestions: Cleared = [...cleared];
  const proposals = cuttingOrder(
    features.filter((f) => !taken.has(f.key)).map((f, i) => ({ ...proposalFor(f, m), id: String(i) })),
  ).map((spec) => {
    const { id: _id, ...rest } = spec;
    void _id;
    return planRow(doc, model, byKey.get(rest.key)!, null, rest, m, stock, values, clearedBySuggestions);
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

/** The area of picked shapes: shapes inside other picked shapes become islands. Null if one is gone. */
export function shapesRegion(doc: BilldDocument, keys: readonly string[]): Paths64 | null {
  const loops = findLoops(doc, true);
  const picked = keys.map((k) => loops.find((l) => l.key === k));
  if (picked.some((l) => !l)) return null;
  return union(
    picked.map((l) => l!.polygon.map(([x, y]) => ({ x: Math.round(x * SCALE), y: Math.round(y * SCALE) }))),
    FillRule.EvenOdd,
  );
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
