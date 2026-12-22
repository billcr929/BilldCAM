// Smart CAM, part 2: turn what recognize.ts found into toolpaths. Accepted
// toolpaths keep their settings; features with no toolpath yet come back as
// proposals waiting for OK. Nothing here is stored: it is worked out from the
// document every time, so it never drifts from the model.

import type { BilldDocument, BuildStep, Material, Tool, ToolCut, Toolpath } from '../core/model';
import type { ToolpathSpec } from '../core/camCommands';
import { cuttingOrder } from '../core/camCommands';
import { FillRule, union, type Paths64 } from 'clipper2-ts';
import { findLoops } from '../core/regions';
import { SCALE, offset } from './clip';
import { MoveList, moveLengths, type Move } from './moves';
import { pocket } from './pocket';
import { profile } from './profile';
import { OPS_FOR, camModel, recognize, uncutSteps, type CamFeature } from './recognize';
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
  readonly spec: ToolpathSpec;
  readonly tool: Tool | null;
  readonly cut: ResolvedCut | null;
  readonly moves: readonly Move[];
  readonly error: string | null;
  /** Estimated cutting time. */
  readonly seconds: number;
  /** Goes all the way through the stock, so tabs make sense. */
  readonly through: boolean;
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

/** The area and heights a toolpath cuts, from its feature or picked shapes, with its own depths. */
function targetOf(doc: BilldDocument, feature: CamFeature | null, spec: ToolpathSpec, stock: StockBox): Target | string {
  let region: Paths64;
  let top: number;
  let bottom: number | null;
  if (spec.shapes) {
    if (spec.shapes.length === 0) return 'Pick the shapes to cut';
    const loops = findLoops(doc, true);
    const picked = spec.shapes.map((k) => loops.find((l) => l.key === k));
    if (picked.some((l) => !l)) return 'A picked shape is gone from the sketch';
    // Shapes inside other picked shapes become islands.
    region = union(
      picked.map((l) => l!.polygon.map(([x, y]) => ({ x: Math.round(x * SCALE), y: Math.round(y * SCALE) }))),
      FillRule.EvenOdd,
    );
    top = stock.top;
    bottom = null;
  } else {
    if (!feature) return 'What it cut is gone from the model';
    region = feature.region;
    top = feature.top;
    bottom = feature.bottom;
  }
  if (spec.startDepth !== undefined) top = stock.top - spec.startDepth;
  if (spec.cutDepth !== undefined) bottom = top - spec.cutDepth;
  else if (spec.shapes) return 'Enter the cut depth';
  else if (spec.startDepth !== undefined) bottom = Math.min(bottom!, top);
  if (bottom! < stock.bottom - 1e-6) return 'It cuts deeper than the stock';
  if (top - bottom! < 1e-6) return 'Nothing to cut between start and cut depth';
  return { region, top, bottom: bottom!, through: bottom! <= stock.bottom + 1e-6 };
}

function planRow(doc: BilldDocument, feature: CamFeature | null, toolpath: Toolpath | null, spec: ToolpathSpec, m: Material, stock: StockBox): PlannedRow {
  const empty = { feature, toolpath, spec, moves: [] as Move[], seconds: 0, through: false };
  const target = targetOf(doc, feature, spec, stock);
  if (typeof target === 'string') return { ...empty, tool: null, cut: null, error: target };
  const r = resolveCut(spec, m);
  if (typeof r === 'string') return { ...empty, tool: null, cut: null, error: r };
  const { tool, cut } = r;
  if (feature && !spec.shapes && !OPS_FOR[feature.kind].includes(spec.op)) return { ...empty, tool, cut, error: 'That operation doesn’t fit this feature' };
  const { region, top, bottom, through } = target;
  const radius = tool.diameter / 2;
  const climb = spec.direction === 'climb';
  const p = { r: radius, stepover: cut.stepover * tool.diameter, stepdown: cut.stepdown, climb };
  const bf = spec.op === 'pocket' ? spec.bottomFinish : undefined;
  const sf = spec.sideFinish;
  if (bf && bf.stepover === undefined) return { ...empty, tool, cut, error: 'Enter the bottom finish stepover' };
  if (sf && sf.step === undefined) return { ...empty, tool, cut, error: 'Enter the side finish step' };
  const sideLeave = sf ? sf.passes * sf.step! : 0;
  const floorLeave = bf ? Math.min(bf.leave, top - bottom) : 0;
  const list = new MoveList(stock.safe);
  const tabs = through && spec.op !== 'pocket' && spec.tabs > 0 ? { count: spec.tabs, width: m.tabWidth, height: m.tabHeight } : null;
  const side = spec.op === 'profileOutside' ? 'outside' : 'inside';
  let error: string | null;
  // Roughing leaves the finish allowances on the walls and floor.
  if (spec.op === 'pocket') {
    const rough = sideLeave > 0 ? offset(region, -sideLeave) : region;
    error = floorLeave < top - bottom - 1e-9 ? pocket(rough, top, bottom + floorLeave, p, list) : null;
    if (!error && bf) error = pocket(rough, bottom + floorLeave, bottom, { ...p, stepover: bf.stepover! * tool.diameter }, list, [bottom]);
  } else error = profile(region, top, bottom, side, { ...p, r: radius + sideLeave }, tabs, list);
  // Then the walls, one step at a time, ending exactly on the line.
  for (let k = 1; !error && sf && k <= sf.passes; k++) {
    const left = sideLeave - k * sf.step!;
    const fp = { ...p, r: radius + Math.max(0, left), climb: sf.reverse ? !climb : climb };
    error = profile(region, top, bottom, side, fp, tabs, list);
  }
  if (error) return { ...empty, tool, cut, error };
  const len = moveLengths(list.moves);
  const seconds = 60 * (len.cut / cut.feed + len.plunge / cut.plunge + len.rapid / RAPID);
  return { feature, toolpath, spec, tool, cut, moves: list.moves, error: null, seconds, through };
}

export function planCam(doc: BilldDocument): CamPlan {
  const model = camModel(doc);
  const stock = resolveStock(doc, model);
  const uncut = uncutSteps(doc);
  if (typeof stock === 'string' || !doc.stock) return { stock, features: [], rows: [], proposals: [], uncut };
  const m = doc.stock.material;
  const features = recognize(doc, model, stock);
  const byKey = new Map(features.map((f) => [f.key, f]));
  // Picked-shape toolpaths have no feature.
  const rows = doc.toolpaths.map((t) => {
    const f = t.shapes ? null : byKey.get(t.key) ?? null;
    if (!t.enabled) return { feature: f, toolpath: t, spec: t, tool: null, cut: null, moves: [], error: null, seconds: 0, through: false };
    return planRow(doc, f, t, t, m, stock);
  });
  const taken = new Set(doc.toolpaths.map((t) => t.key));
  const proposals = cuttingOrder(
    features.filter((f) => !taken.has(f.key)).map((f, i) => ({ ...proposalFor(f, m), id: String(i) })),
  ).map((spec) => {
    const { id: _id, ...rest } = spec;
    void _id;
    return planRow(doc, byKey.get(rest.key)!, null, rest, m, stock);
  });
  return { stock, features, rows, proposals, uncut };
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
