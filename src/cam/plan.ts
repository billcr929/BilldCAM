// Smart CAM, part 2: turn what recognize.ts found into toolpaths. Accepted
// toolpaths keep their settings; features with no toolpath yet come back as
// proposals waiting for OK. Nothing here is stored: it is worked out from the
// document every time, so it never drifts from the model.

import type { BilldDocument, BuildStep, Material, Tool, ToolCut, Toolpath } from '../core/model';
import type { ToolpathSpec } from '../core/camCommands';
import { bitFor, cuttingOrder } from '../core/camCommands';
import { FillRule, xor, type Paths64 } from 'clipper2-ts';
import { evalLength, plainName, type Named, type NameLookup } from '../core/expr';
import { resolveToolpath } from '../core/formulas';
import { variableLookup } from '../core/variables';
import type { BuiltModel } from '../core/solid';
import { MIN_AREA, SCALE, areaMm2, centre, meet, minus, offset, pieces, sweptByLoops, unite } from './clip';
import { MoveList, moveSeconds, type Move } from './moves';
import { pocket } from './pocket';
import { profile, profileLoops, type TabPlan } from './profile';
import { OPS_FOR, camModel, featureFor, recognize, uncutSteps, type CamFeature } from './recognize';
import { boardSpans, boardUnder, modelOnBoard } from './boards';
import { modelOnSheet, piecesOn, shapesRegion } from './sheets';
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
  /** Its settings, with equations worked out. */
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
  const spans = boardSpans(doc);
  const open = doc.boards.find((b) => b.setup === null)!.id;
  const here = (p: Paths64) => boardUnder(spans, p) === open;
  if (!pieces(shapesRegion(doc, keys, false) ?? []).every(here)) return 'A picked shape isn’t on this stock';
  return pieces(all).filter(here).flat();
}

/** The area and heights a toolpath cuts, from its feature or picked shapes, with its own depths. */
function targetOf(doc: BilldDocument, feature: CamFeature | null, spec: ToolpathSpec, stock: StockBox, values: NameLookup): Target | string {
  let region: Paths64;
  let top: number;
  let bottom: number | null;
  if (spec.shapes) {
    if (spec.shapes.length === 0) return 'Pick the shapes to cut';
    const r = pickedRegion(doc, spec.shapes);
    if (typeof r === 'string') return r;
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

/** V-carve the area: to its outline at the start depth, and no deeper than the cut depth when one is set. */
function planVCarve(target: Target, spec: ToolpathSpec, tool: Tool, cut: ResolvedCut, stock: StockBox, cleared: Cleared): Pick<PlannedRow, 'error'> & Partial<PlannedRow> {
  const { region, top, bottom } = target;
  const angle = tool.angle!;
  let materialTop = stock.top;
  if (top < stock.top - 1e-6 && clearedTo(region, top, cleared)) {
    // Down in a cleared pocket the bit widens above the start depth, and needs that room too.
    if (!clearedTo(offset(region, (stock.top - top) * wallSlope(angle)), top, cleared)) return { error: 'The V-bit would hit the wall above the start depth' };
    materialTop = top;
  }
  const r = carveOnce({
    region,
    top,
    materialTop,
    flatDepth: bottom === null ? null : top - bottom,
    cut: { bit: { angle, diameter: tool.diameter }, stepdown: cut.stepdown, stepover: cut.stepover * tool.diameter, climb: spec.direction === 'climb' },
    clearing: null,
    safe: stock.safe,
  });
  if (typeof r === 'string') return { error: r };
  if (r.bottom < stock.bottom - 1e-6) return { error: 'It cuts deeper than the stock' };
  return { error: null, moves: r.carve, depth: top - r.bottom, seconds: moveSeconds(r.carve, { feed: cut.feed, plunge: cut.plunge, rapid: RAPID }) };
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
  if (spec.op === 'vcarve') return { ...empty, tool, cut, ...planVCarve(target, spec, tool, cut, stock, cleared) };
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
  // Nothing above the stock top is wood; below it nothing is assumed cleared by other toolpaths.
  const p = { r: radius, stepover: cut.stepover * tool.diameter, stepdown: cut.stepdown, climb, clear: stock.top, ramp: spec.plungeStraight ? null : { angle: spec.rampAngle } };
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
  const reachedIn = (area: Paths64) => (spec.op === 'pocket' ? offset(offset(area, -radius), radius) : meet(swept, area));
  const reached = spec.op === 'pocket' ? reachedIn(region) : swept;
  // Wood still standing above the start depth: the bit has to go through it
  // anyway, so it's cut in passes from the stock top, unless earlier toolpaths
  // already cleared this whole area down to the start.
  let from = top;
  if (top < stock.top - 1e-6 && !clearedTo(reached, top, cleared)) from = stock.top;
  // Separate areas are finished one at a time, nearest next, instead of hopping between them on every pass.
  const cutPiece = (region: Paths64): string | null => {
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
  const fits = (area: Paths64) => side === 'outside' || areaMm2(offset(area, -(radius + sideLeave))) > 0;
  const done: Paths64[] = [];
  const error = areas.length > 1 ? inTurn(areas, list, fits, cutPiece, done) : cutPiece(region);
  if (error) return { ...empty, tool, cut, error };
  // Counted as drawn: wood left on the sides can already join two of them.
  const parts = spec.op === 'profileOutside' ? pieces(line).length : 0;
  // Parts closer together than the bit would be cut around as one, and never come apart.
  if (parts > 1 && pieces(offset(region, radius + sideLeave)).length < parts) return { ...empty, tool, cut, error: 'The bit doesn’t fit between the parts' };
  // Parts beside it are checked against the real path: leaving wood on the sides moves the bit closer to them.
  const hitsNext = areaMm2(meet(swept, offset(beside, -0.05))) > 0.05;
  if (hitsNext || cutsIntoModel(model, sweptAsDrawn, top, Math.max(bottom, depthBottom))) return { ...empty, tool, cut, error: 'The bit would cut into the part next to it' };
  // Areas left out still have their wood: a later toolpath must not come down fast into them.
  cleared.push({ area: done.length < areas.length && areas.length > 1 ? done.reduce<Paths64>((all, a) => unite(all, reachedIn(a)), []) : reached, floor: bottom });
  const seconds = moveSeconds(list.moves, { feed: cut.feed, plunge: cut.plunge, rapid: RAPID });
  return { feature, toolpath, spec, tool, cut, moves: list.moves, error: null, seconds, ...known };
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
  const taken = new Set(doc.toolpaths.map((t) => t.key));
  const cleared: Cleared = [];
  const rows = doc.toolpaths.map((t) => {
    let f = t.shapes ? null : byKey.get(t.key) ?? null;
    if (!f && !t.shapes) {
      // The first toolpath for one of a pattern's holes takes them all; the rest have nothing left to cut.
      const group = featureFor(byKey, t.key);
      if (group && !taken.has(group.key)) {
        f = group;
        taken.add(group.key);
      }
    }
    const spec = resolveToolpath(doc, t, values);
    if (typeof spec === 'string') return { feature: f, toolpath: t, spec: t, tool: null, cut: null, moves: [], error: t.enabled ? spec : null, seconds: 0, through: false, depth: null };
    if (!t.enabled) return { feature: f, toolpath: t, spec, tool: null, cut: null, moves: [], error: null, seconds: 0, through: false, depth: null };
    if (nested) {
      const away = f || t.shapes ? undefined : featureFor(others, t.key);
      if (away && (away.key === t.key || !taken.has(away.key))) return idle(t, spec, away);
      const picked = t.shapes?.length ? pickedRegion(doc, t.shapes) : 'none';
      if (typeof picked !== 'string' && piecesOn(doc.sheets!, stock, picked).length === 0) return idle(t, spec, null);
    }
    return planRow(doc, model, f, t, spec, m, stock, values, cleared, neighbours(doc, t));
  });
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
    out.cutDepthExpr = 'Stock.thickness';
    return out as Partial<Toolpath>;
  }
  // With extra stock on top, the pocket's own depth stops short: go down to its floor.
  const cutExpr = n ? follow(cut, `${n}.depth`, `Stock.top - ${n}.bottom`) : undefined;
  if (cutExpr) out.cutDepthExpr = cutExpr;
  else out.cutDepth = cut;
  if (start > 1e-6) {
    const startExpr = n ? follow(start, `Stock.top - ${n}.top`) : undefined;
    if (startExpr) out.startDepthExpr = startExpr;
    else out.startDepth = start;
  }
  return out as Partial<Toolpath>;
}
