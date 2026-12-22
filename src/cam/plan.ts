// Smart CAM, part 2: turn what recognize.ts found into toolpaths. Accepted
// toolpaths keep their settings; features with no toolpath yet come back as
// proposals waiting for OK. Nothing here is stored: it is worked out from the
// document every time, so it never drifts from the model.

import type { BilldDocument, BuildStep, Material, Side, Tool, ToolCut, Toolpath, TwoSided } from '../core/model';
import type { ToolpathSpec } from '../core/camCommands';
import { cuttingOrder } from '../core/camCommands';
import { FillRule, union, xor, type Paths64 } from 'clipper2-ts';
import { findLoops } from '../core/regions';
import { evalLength, type NameLookup } from '../core/expr';
import { flipModel, type BuiltModel } from '../core/solid';
import { SCALE, areaMm2, meet, minus, offset, rectPaths, sweptByLoops, unite } from './clip';
import { APPROACH, MoveList, moveLengths, passDepths, type Move } from './moves';
import { pocket } from './pocket';
import { profile, profileLoops, type TabPlan } from './profile';
import { OPS_FOR, camModel, recognize, uncutSteps, type CamFeature } from './recognize';
import { resolveStock, type StockBox } from './stock';
import { discs, otherSide, pinCentres, sideBoxes, turnModel, turnOf, turnPaths, type Turn } from './turn';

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
  /** In a two-sided job, with the board as it lies when this face is cut (see turn.ts). */
  readonly moves: readonly Move[];
  readonly error: string | null;
  /** Estimated cutting time. */
  readonly seconds: number;
  /** Goes all the way through the stock, so tabs make sense. */
  readonly through: boolean;
  /** How deep it cuts, mm; null when that can't be worked out. */
  readonly depth: number | null;
  /** The face it cuts. */
  readonly side: Side;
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
    toolId: f.kind === 'pins' ? pinTool(f, m) : op === 'pocket' ? m.pocketTool : m.profileTool,
    direction: 'climb',
    tabs: op === 'pocket' ? 0 : defaultTabs(f),
    enabled: true,
    ...(f.side === 'bottom' ? { side: 'bottom' as const } : {}),
  };
}

export function resolveCut(spec: ToolpathSpec, m: Material): { tool: Tool; cut: ResolvedCut } | string {
  const tool = m.tools.find((t) => t.id === spec.toolId);
  if (!tool) return 'Its bit is not in the material’s list';
  if (tool.type !== 'flat') return `${tool.name} can’t cut this yet`;
  const base: ToolCut | undefined = m.cuts.find((c) => c.toolId === tool.id);
  const pick = (k: keyof ResolvedCut): number | undefined => spec[k] ?? base?.[k];
  const rpm = pick('rpm');
  const feed = pick('feed');
  const plunge = pick('plunge');
  const stepdown = pick('stepdown');
  const stepover = pick('stepover');
  // Nothing is filled in for the user: a missing number stops the toolpath.
  const missing = [
    [rpm, 'spindle speed'],
    [feed, 'feed'],
    [plunge, 'plunge'],
    [stepdown, 'pass depth'],
    [stepover, 'stepover'],
  ]
    .filter(([v, name]) => v === undefined && (name !== 'stepover' || spec.op === 'pocket'))
    .map(([, name]) => name as string);
  if (missing.length) return `Enter ${missing.join(', ')} for ${tool.name}`;
  return { tool, cut: { rpm: rpm!, feed: feed!, plunge: plunge!, stepdown: stepdown!, stepover: stepover ?? 0.4 } };
}

/** What one toolpath cuts: its area and the heights it runs between. */
interface Target {
  readonly region: Paths64;
  readonly top: number;
  readonly bottom: number;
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
function targetOf(doc: BilldDocument, feature: CamFeature | null, spec: ToolpathSpec, { stock, turn }: Setup, values: NameLookup): Target | string {
  let region: Paths64;
  let top: number;
  let bottom: number | null;
  if (spec.shapes) {
    if (spec.shapes.length === 0) return 'Pick the shapes to cut';
    const r = shapesRegion(doc, spec.shapes);
    if (!r) return 'A picked shape is gone from the sketch';
    region = turn ? turnPaths(r, turn) : r;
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
  else if (spec.shapes) return 'Enter the cut depth';
  else if (startDepth !== undefined) bottom = Math.min(bottom!, top);
  // Pin holes go on into the table, as deep as the stock setup says.
  const lowest = feature?.kind === 'pins' ? feature.bottom : stock.bottom;
  if (bottom! < lowest - 1e-6) return 'It cuts deeper than the stock';
  if (top - bottom! < 1e-6) return 'Nothing to cut between start and cut depth';
  return { region, top, bottom: bottom!, through: feature?.kind !== 'pins' && bottom! <= stock.bottom + 1e-6 };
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
const PIN_FIT = 0.025;
/** Bits stay this far off the pins, mm. */
const PIN_CLEAR = 0.5;

/** Straight down in steps of `stepdown`, lifting out each time to clear the chips. */
function drill(region: Paths64, from: number, bottom: number, stepdown: number, list: MoveList) {
  for (const path of region) {
    const xs = path.map((p) => p.x / SCALE);
    const ys = path.map((p) => p.y / SCALE);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2;
    const y = (Math.min(...ys) + Math.max(...ys)) / 2;
    let done = from;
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

function planRow(doc: BilldDocument, setup: Setup, feature: CamFeature | null, toolpath: Toolpath | null, spec: ToolpathSpec, m: Material, values: NameLookup): PlannedRow {
  const { model, stock, cleared, two, side: face } = setup;
  const target = targetOf(doc, feature, spec, setup, values);
  const known = { side: face, ...(typeof target === 'string' ? { through: false, depth: null } : { through: target.through, depth: target.top - target.bottom }) };
  const empty = { feature, toolpath, spec, moves: [] as Move[], seconds: 0, ...known };
  if (typeof target === 'string') return { ...empty, tool: null, cut: null, error: target };
  const r = resolveCut(spec, m);
  if (typeof r === 'string') return { ...empty, tool: null, cut: null, error: r };
  const { tool, cut } = r;
  if (feature && !spec.shapes && !OPS_FOR[feature.kind].includes(spec.op)) return { ...empty, tool, cut, error: 'That operation doesn’t fit this feature' };
  const { top, bottom, through } = target;
  const radius = tool.diameter / 2;
  // The board has to lie flat once it is turned over: run off its edges so no corners are left standing.
  const region = two && feature?.kind === 'surface' ? offset(target.region, radius) : target.region;
  const climb = spec.direction === 'climb';
  // Nothing above the stock top is wood; below it nothing is assumed cleared by other toolpaths.
  const p = { r: radius, stepover: cut.stepover * tool.diameter, stepdown: cut.stepdown, climb, clear: stock.top };
  const bf = spec.op === 'pocket' ? spec.bottomFinish : undefined;
  const sf = spec.sideFinish;
  if (bf && bf.stepover === undefined) return { ...empty, tool, cut, error: 'Enter the bottom finish stepover' };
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
    return { ...empty, tool, cut, moves: list.moves, error: null, seconds: secondsOf(list.moves, cut) };
  }
  if (two && !two.second && two.more && through && spec.op === 'profileOutside' && spec.tabs === 0) {
    return { ...empty, tool, cut, error: 'It needs tabs: the part would come loose before the board is turned over' };
  }
  const tabs = through && spec.op !== 'pocket' && spec.tabs > 0 ? { count: spec.tabs, width: m.tabWidth, height: m.tabHeight } : null;
  const side = spec.op === 'profileOutside' ? 'outside' : 'inside';
  const tabPlan: TabPlan = { centres: [], starts: [], span: 0 };
  // Never cut into what the model keeps: a neighbouring part closer than the
  // bit, or a part standing inside a hole.
  let swept: Paths64;
  if (spec.op === 'pocket') swept = region;
  else {
    const toPaths = (ls: readonly (readonly (readonly [number, number])[])[]) => ls.map((l) => l.map(([x, y]) => ({ x: Math.round(x * SCALE), y: Math.round(y * SCALE) })));
    swept = [];
    for (const r of new Set([radius, radius + sideLeave])) {
      const loops = profileLoops(region, side, { ...p, r });
      if (typeof loops !== 'string') swept = unite(swept, sweptByLoops(toPaths(loops), radius));
    }
  }
  // What the bit really reaches: a pocket's sharp inside corners keep their wood.
  const reached = spec.op === 'pocket' ? offset(offset(region, -radius), radius) : swept;
  // Wood still standing above the start depth: the bit has to go through it
  // anyway, so it's cut in passes from the stock top, unless earlier toolpaths
  // already cleared this whole area down to the start.
  let from = top;
  if (top < stock.top - 1e-6) {
    let gone: Paths64 = [];
    for (const c of cleared) if (c.floor <= top + 1e-6) gone = unite(gone, c.area);
    if (areaMm2(minus(reached, offset(gone, 0.05))) > 0.05) from = stock.top;
  }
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
  if (cutsIntoModel(model, swept, top, bottom)) return { ...empty, tool, cut, error: 'The bit would cut into the part next to it' };
  if (two && feature?.kind !== 'surface' && areaMm2(meet(offset(swept, PIN_CLEAR), two.pins)) > 0.01) return { ...empty, tool, cut, error: 'The bit would hit a pin' };
  if (two && tabs && side === 'outside' && !tabsHold(setup, tabPlan.centres, radius + sideLeave, bottom, tabs.height)) {
    return { ...empty, tool, cut, error: 'The part has no edge there for the tabs to hold' };
  }
  cleared.push({ area: reached, floor: bottom });
  return { feature, toolpath, spec, tool, cut, moves: list.moves, error: null, seconds: secondsOf(list.moves, cut), ...known };
}

function secondsOf(moves: readonly Move[], cut: ResolvedCut): number {
  const len = moveLengths(moves);
  return 60 * (len.cut / cut.feed + len.plunge / cut.plunge + len.rapid / RAPID);
}

/** The highest wood left on a face once `cleared` is gone: what the board lies on when it is turned over. */
function restHeight(box: StockBox, cleared: Cleared): number {
  const all = rectPaths(box.minX, box.minY, box.maxX, box.maxY);
  for (const floor of [...new Set(cleared.map((c) => c.floor))].sort((a, b) => a - b)) {
    let gone: Paths64 = [];
    for (const c of cleared) if (c.floor <= floor + 1e-6) gone = unite(gone, c.area);
    if (areaMm2(minus(all, offset(gone, 0.02))) < 0.01) return floor;
  }
  return box.top;
}

/** What there is to cut on each face, each in the coordinates the board has with that face up. */
function twoSidedFeatures(doc: BilldDocument, model: BuiltModel, full: StockBox, turn: Turn, two: TwoSided) {
  const first = two.first;
  const second = otherSide(first);
  const above = recognize(doc, model, full);
  const under = recognize(doc, flipModel(model, turn.zSum), full, 'bottom');
  const goesThrough = (f: CamFeature) => f.kind === 'hole' || f.kind === 'outline';
  const pins = pinCentres(doc.stock!, full);
  const own: CamFeature[] = [
    ...above.filter((f) => !goesThrough(f)).map((f) => ({ ...f, side: 'top' as const })),
    ...under.filter((f) => !goesThrough(f)).map((f) => ({ ...f, side: 'bottom' as const, key: `under/${f.key}`, region: turnPaths(f.region, turn) })),
  ];
  if (pins.length) {
    own.unshift({
      key: 'pins',
      name: 'Pin holes',
      kind: 'pins',
      region: discs(pins, two.pins!.diameter / 2),
      top: full.top,
      bottom: full.bottom - two.pins!.into,
      through: false,
      side: first,
      stepIds: [],
    });
  }
  // Holes and outlines wait for the second face, so the part stays in the board until the end.
  const through = above.filter(goesThrough).map((f) => ({ ...f, side: second }));
  /** A feature as it is with `side` up; holes and outlines can be cut from either face. */
  const on = (f: CamFeature, side: Side, box: StockBox): CamFeature =>
    goesThrough(f) ? { ...f, side, region: side === 'bottom' ? turnPaths(f.region, turn) : f.region, top: box.top, bottom: box.bottom } : f;
  return { own, through, on };
}

function planTwoSided(doc: BilldDocument, model: BuiltModel, full: StockBox, uncut: readonly BuildStep[]): CamPlan {
  const stock = doc.stock!;
  const m = stock.material;
  const two = stock.twoSided!;
  const first = two.first;
  const second = otherSide(first);
  const turn = turnOf(two.turn, full);
  const { own, through, on } = twoSidedFeatures(doc, model, full, turn, two);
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

  const rows = new Map<string, PlannedRow>();
  const rowsOn = (setup: Setup) => {
    for (const t of doc.toolpaths) {
      if (sideOf(t) !== setup.side) continue;
      const found = t.shapes ? null : byKey.get(t.key) ?? null;
      const f = found && on(found, setup.side, setup.stock);
      if (!t.enabled) rows.set(t.id, { feature: f, toolpath: t, spec: t, tool: null, cut: null, moves: [], error: null, seconds: 0, through: false, depth: null, side: setup.side });
      else if (f && f.side !== setup.side) rows.set(t.id, { feature: f, toolpath: t, spec: t, tool: null, cut: null, moves: [], error: `It is cut from the ${f.side}`, seconds: 0, through: false, depth: null, side: setup.side });
      else rows.set(t.id, planRow(doc, setup, f, t, t, m, values));
    }
  };
  const proposalsOn = (setup: Setup) =>
    cuttingOrder([...own, ...through].filter((f) => f.side === setup.side && !taken.has(f.key)).map((f, i) => ({ ...proposalFor(f, m), id: String(i) }))).map(({ id: _id, ...spec }) => {
      void _id;
      return planRow(doc, setup, on(byKey.get(spec.key)!, setup.side, setup.stock), null, spec, m, values);
    });

  const more = doc.toolpaths.some((t) => t.enabled && sideOf(t) === second);
  const one = setupFor(first, sideBoxes(stock, full, turn)[first], more, []);
  rowsOn(one);
  // The second face is planned on what the first one leaves: the board lies lower if all of it was cut down.
  const boxes = sideBoxes(stock, full, turn, restHeight(one.stock, one.cleared));
  const next = setupFor(second, boxes[second], false, []);
  rowsOn(next);
  // Suggestions are worked out as if they were all accepted.
  const oneAfter = { ...one, cleared: [...one.cleared] };
  const proposals = proposalsOn(oneAfter);
  const after = sideBoxes(stock, full, turn, restHeight(one.stock, oneAfter.cleared));
  proposals.push(...proposalsOn({ ...next, stock: after[second], cleared: [...next.cleared] }));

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
    rows: doc.toolpaths.map((t) => rows.get(t.id)!),
    proposals,
    uncut,
    values,
    two: { first, turn, boxes, pins, pinLength },
  };
}

export function planCam(doc: BilldDocument): CamPlan {
  const model = camModel(doc);
  const stock = resolveStock(doc, model);
  const uncut = uncutSteps(doc);
  if (typeof stock === 'string' || !doc.stock) return { stock, features: [], rows: [], proposals: [], uncut, values: camValues(doc, model, null), two: null };
  if (doc.stock.twoSided) return planTwoSided(doc, model, stock, uncut);
  uncut.push(...doc.steps.filter((s) => s.enabled && s.kind === 'cut' && s.side === 'bottom'));
  const m = doc.stock.material;
  const features = recognize(doc, model, stock);
  const values = camValues(doc, model, stock);
  const byKey = new Map(features.map((f) => [f.key, f]));
  // Picked-shape toolpaths have no feature.
  const setup: Setup = { side: 'top', model, stock, turn: null, cleared: [], two: null };
  const rows = doc.toolpaths.map((t) => {
    const f = t.shapes ? null : byKey.get(t.key) ?? null;
    const none = { feature: f, toolpath: t, spec: t, tool: null, cut: null, moves: [], error: null, seconds: 0, through: false, depth: null, side: 'top' as const };
    if (!t.enabled) return none;
    if (t.side === 'bottom') return { ...none, side: 'bottom' as const, error: 'It cuts the bottom, but the stock is set to one side' };
    return planRow(doc, setup, f, t, t, m, values);
  });
  const taken = new Set(doc.toolpaths.map((t) => t.key));
  const suggested: Setup = { ...setup, cleared: [...setup.cleared] };
  const proposals = cuttingOrder(
    features.filter((f) => !taken.has(f.key)).map((f, i) => ({ ...proposalFor(f, m), id: String(i) })),
  ).map((spec) => {
    const { id: _id, ...rest } = spec;
    void _id;
    return planRow(doc, suggested, byKey.get(rest.key)!, null, rest, m, values);
  });
  return { stock, features, rows, proposals, uncut, values, two: null };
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
  const n = step?.name.replace(/\s+/g, '');
  const start = stock.top - f.top;
  const out: Record<string, unknown> = {};
  // A through-cut goes from the stock top to its bottom.
  if (f.through) {
    const full = plan.stock as StockBox;
    // A board already surfaced on the other face is thinner than the stock.
    if (stock.bottom > full.bottom + 1e-6) out.cutDepth = stock.top - stock.bottom;
    else out.cutDepthExpr = 'Stock.thickness';
    return out as Partial<Toolpath>;
  }
  if (n && step!.kind !== 'extrude') out.cutDepthExpr = `${n}.depth`;
  else out.cutDepth = f.top - f.bottom;
  if (start > 1e-6) {
    if (n && step!.kind !== 'extrude') out.startDepthExpr = side === 'bottom' ? `${n}.bottom - Stock.bottom` : `Stock.top - ${n}.top`;
    else out.startDepth = start;
  }
  return out as Partial<Toolpath>;
}
