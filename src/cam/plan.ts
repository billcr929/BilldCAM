// Smart CAM, part 2: turn what recognize.ts found into toolpaths. Accepted
// toolpaths keep their settings; features with no toolpath yet come back as
// proposals waiting for OK. Nothing here is stored: it is worked out from the
// document every time, so it never drifts from the model.

import type { BilldDocument, BuildStep, Material, Tool, ToolCut, Toolpath } from '../core/model';
import type { ToolpathSpec } from '../core/camCommands';
import { cuttingOrder } from '../core/camCommands';
import { FillRule, union, xor, type Paths64 } from 'clipper2-ts';
import { keysWithCopies } from '../core/patterns';
import { findLoops } from '../core/regions';
import { evalLength, plainName, type Named, type NameLookup } from '../core/expr';
import { resolveToolpath } from '../core/formulas';
import { variableLookup } from '../core/variables';
import type { BuiltModel } from '../core/solid';
import { SCALE, areaMm2, centre, meet, minus, offset, pieces, sweptByLoops, unite } from './clip';
import { MoveList, moveLengths, type Move } from './moves';
import { pocket } from './pocket';
import { profile, profileLoops, type TabPlan } from './profile';
import { OPS_FOR, camModel, featureFor, recognize, uncutSteps, type CamFeature } from './recognize';
import { resolveStock, type StockBox } from './stock';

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
    toolId: op === 'pocket' ? m.pocketTool : m.profileTool,
    direction: 'climb',
    tabs: op === 'pocket' ? 0 : defaultTabs(f),
    enabled: true,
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
  else if (spec.shapes) return 'Enter the cut depth';
  else if (startDepth !== undefined) bottom = Math.min(bottom!, top);
  if (bottom! < stock.bottom - 1e-6) return 'It cuts deeper than the stock';
  if (top - bottom! < 1e-6) return 'Nothing to cut between start and cut depth';
  return { region, top, bottom: bottom!, through: bottom! <= stock.bottom + 1e-6 };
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

function planRow(doc: BilldDocument, model: BuiltModel, feature: CamFeature | null, toolpath: Toolpath | null, spec: ToolpathSpec, m: Material, stock: StockBox, values: NameLookup, cleared: Cleared): PlannedRow {
  const target = targetOf(doc, feature, spec, stock, values);
  const known = typeof target === 'string' ? { through: false, depth: null } : { through: target.through, depth: target.top - target.bottom };
  const empty = { feature, toolpath, spec, moves: [] as Move[], seconds: 0, ...known };
  if (typeof target === 'string') return { ...empty, tool: null, cut: null, error: target };
  const r = resolveCut(spec, m);
  if (typeof r === 'string') return { ...empty, tool: null, cut: null, error: r };
  const { tool, cut } = r;
  if (feature && !spec.shapes && !OPS_FOR[feature.kind].includes(spec.op)) return { ...empty, tool, cut, error: 'That operation doesn’t fit this feature' };
  const { region, top, bottom, through } = target;
  const radius = tool.diameter / 2;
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
  const tabs = through && spec.op !== 'pocket' && spec.tabs > 0 ? { count: spec.tabs, width: m.tabWidth, height: m.tabHeight } : null;
  const side = spec.op === 'profileOutside' ? 'outside' : 'inside';
  const areas = pieces(region);
  // Never cut into what the model keeps: a neighbouring part closer than the
  // bit, or a part standing inside a hole.
  let swept: Paths64;
  if (spec.op === 'pocket') swept = region;
  else {
    const toPaths = (ls: readonly (readonly (readonly [number, number])[])[]) => ls.map((l) => l.map(([x, y]) => ({ x: Math.round(x * SCALE), y: Math.round(y * SCALE) })));
    swept = [];
    for (const r of new Set([radius, radius + sideLeave])) {
      const loops = areas.flatMap((a) => {
        const own = profileLoops(a, side, { ...p, r });
        return typeof own === 'string' ? [] : own;
      });
      if (loops.length) swept = unite(swept, sweptByLoops(toPaths(loops), radius));
    }
  }
  // What the bit really reaches: a pocket's sharp inside corners keep their wood.
  const reachedIn = (area: Paths64) => (spec.op === 'pocket' ? offset(offset(area, -radius), radius) : meet(swept, area));
  const reached = spec.op === 'pocket' ? reachedIn(region) : swept;
  // Wood still standing above the start depth: the bit has to go through it
  // anyway, so it's cut in passes from the stock top, unless earlier toolpaths
  // already cleared this whole area down to the start.
  let from = top;
  if (top < stock.top - 1e-6) {
    let gone: Paths64 = [];
    for (const c of cleared) if (c.floor <= top + 1e-6) gone = unite(gone, c.area);
    if (areaMm2(minus(reached, offset(gone, 0.05))) > 0.05) from = stock.top;
  }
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
  // Parts closer together than the bit would be cut around as one, and never come apart.
  if (spec.op === 'profileOutside' && areas.length > 1 && pieces(offset(region, radius + sideLeave)).length < areas.length) return { ...empty, tool, cut, error: 'The bit doesn’t fit between the parts' };
  if (cutsIntoModel(model, swept, top, bottom)) return { ...empty, tool, cut, error: 'The bit would cut into the part next to it' };
  // Areas left out still have their wood: a later toolpath must not come down fast into them.
  cleared.push({ area: done.length < areas.length && areas.length > 1 ? done.reduce<Paths64>((all, a) => unite(all, reachedIn(a)), []) : reached, floor: bottom });
  const len = moveLengths(list.moves);
  const seconds = 60 * (len.cut / cut.feed + len.plunge / cut.plunge + len.rapid / RAPID);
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
  const taken = new Set(doc.toolpaths.map((t) => t.key));
  const cleared: Cleared = [];
  const rows = doc.toolpaths.map((t) => {
    let f = t.shapes ? null : byKey.get(t.key) ?? null;
    if (!f && !t.shapes) {
      // The first toolpath for one of a pattern's holes takes them all; the rest have nothing left to cut.
      const whole = featureFor(byKey, t.key);
      if (whole && !taken.has(whole.key)) {
        f = whole;
        taken.add(whole.key);
      }
    }
    const spec = resolveToolpath(doc, t, values);
    if (typeof spec === 'string') return { feature: f, toolpath: t, spec: t, tool: null, cut: null, moves: [], error: t.enabled ? spec : null, seconds: 0, through: false, depth: null };
    if (!t.enabled) return { feature: f, toolpath: t, spec, tool: null, cut: null, moves: [], error: null, seconds: 0, through: false, depth: null };
    return planRow(doc, model, f, t, spec, m, stock, values, cleared);
  });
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
  const byKey = new Map(loops.map((l) => [l.key, l]));
  // Even-odd below: a shape listed twice would cancel itself out, so each comes once.
  const picked = [...new Set(keysWithCopies(doc, keys))].map((k) => byKey.get(k));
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
