// Smart CAM, part 2: turn what recognize.ts found into toolpaths. Accepted
// toolpaths keep their settings; features with no toolpath yet come back as
// proposals waiting for OK. Nothing here is stored: it is worked out from the
// document every time, so it never drifts from the model.

import type { BilldDocument, BuildStep, Material, Tool, ToolCut, Toolpath } from '../core/model';
import type { ToolpathSpec } from '../core/camCommands';
import { cuttingOrder } from '../core/camCommands';
import { SCALE } from './clip';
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

function planRow(feature: CamFeature | null, toolpath: Toolpath | null, spec: ToolpathSpec, m: Material, stock: StockBox): PlannedRow {
  const empty = { feature, toolpath, spec, moves: [] as Move[], seconds: 0 };
  if (!feature) return { ...empty, tool: null, cut: null, error: 'What it cut is gone from the model' };
  const r = resolveCut(spec, m);
  if (typeof r === 'string') return { ...empty, tool: null, cut: null, error: r };
  const { tool, cut } = r;
  if (!OPS_FOR[feature.kind].includes(spec.op)) return { ...empty, tool, cut, error: 'That operation doesn’t fit this feature' };
  const list = new MoveList(stock.safe);
  const p = { r: tool.diameter / 2, stepover: cut.stepover * tool.diameter, stepdown: cut.stepdown, climb: spec.direction === 'climb' };
  let error: string | null;
  if (spec.op === 'pocket') error = pocket(feature.region, feature.top, feature.bottom, p, list);
  else {
    const tabs = feature.through && spec.tabs > 0 ? { count: spec.tabs, width: m.tabWidth, height: m.tabHeight } : null;
    error = profile(feature.region, feature.top, feature.bottom, spec.op === 'profileOutside' ? 'outside' : 'inside', p, tabs, list);
  }
  if (error) return { ...empty, tool, cut, error };
  const len = moveLengths(list.moves);
  const seconds = 60 * (len.cut / cut.feed + len.plunge / cut.plunge + len.rapid / RAPID);
  return { feature, toolpath, spec, tool, cut, moves: list.moves, error: null, seconds };
}

export function planCam(doc: BilldDocument): CamPlan {
  const model = camModel(doc);
  const stock = resolveStock(doc, model);
  const uncut = uncutSteps(doc);
  if (typeof stock === 'string' || !doc.stock) return { stock, features: [], rows: [], proposals: [], uncut };
  const m = doc.stock.material;
  const features = recognize(doc, model, stock);
  const byKey = new Map(features.map((f) => [f.key, f]));
  const rows = doc.toolpaths.map((t) => {
    const f = byKey.get(t.key) ?? null;
    if (!t.enabled) return { feature: f, toolpath: t, spec: t, tool: null, cut: null, moves: [], error: null, seconds: 0 };
    return planRow(f, t, t, m, stock);
  });
  const taken = new Set(doc.toolpaths.map((t) => t.key));
  const proposals = cuttingOrder(
    features.filter((f) => !taken.has(f.key)).map((f, i) => ({ ...proposalFor(f, m), id: String(i) })),
  ).map((spec) => {
    const { id: _id, ...rest } = spec;
    void _id;
    return planRow(byKey.get(rest.key)!, null, rest, m, stock);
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
