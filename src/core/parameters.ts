// Every number in the job that can hold an equation, in one list, for the
// parameter table: where it is, what it is worth, and the command that changes
// it. The boxes themselves are described in formulas.ts.

import type { ToolpathPatch } from './camCommands';
import type { Command } from './commands';
import type { BoxKind } from './expr';
import { isDimension } from './constraints';
import { byDiameter } from './fillets';
import { CORNER_NAMES, DIMENSION_NAMES, dimensionBox, PATTERN_BOXES, STEP_BOXES, STOCK_BOXES, TOOLPATH_BOXES } from './formulas';
import type { BilldDocument, BuildStep, PatternLayout, Stock, Toolpath } from './model';

export interface Parameter {
  /** Unique in the job. */
  readonly id: string;
  /** What it belongs to: Pattern1, Pocket1, Stock. */
  readonly owner: string;
  readonly label: string;
  readonly kind: BoxKind;
  /** mm, mm/min or a plain number, as typed (percentages as 40). */
  readonly value: number;
  readonly expr?: string;
  /** Toolpath boxes can also use what the model holds (Pocket1.depth). */
  readonly model: boolean;
  /** The change that puts a new number or equation in. */
  set(value: number, expr?: string): Command;
}

type Boxes = Readonly<Record<string, { readonly kind: BoxKind; readonly label: string }>>;

function without(exprs: Readonly<Record<string, string>> | undefined, key: string, expr: string | undefined): Record<string, string> {
  const { [key]: _old, ...rest } = exprs ?? {};
  return expr ? { ...rest, [key]: expr } : rest;
}

function stepNumbers(s: BuildStep): Record<string, number> {
  return {
    ...(s.start.kind === 'height' ? { startZ: s.start.z } : {}),
    ...(s.go.kind === 'distance' ? { d: s.go.d } : {}),
    ...(s.go.kind === 'upTo' && s.go.level.kind === 'height' ? { toZ: s.go.level.z } : {}),
    ...(s.kind === 'carve' && s.wallAngle !== undefined ? { wallAngle: s.wallAngle } : {}),
  };
}

function setStep(s: BuildStep, key: string, v: number, expr?: string): Command {
  const exprs = expr ? { [key]: expr } : {};
  const base = { type: 'updateStep', id: s.id, exprs } as const;
  if (key === 'startZ') return { ...base, start: { kind: 'height', z: v } };
  if (key === 'd') return { ...base, go: { kind: 'distance', d: v } };
  if (key === 'toZ') return { ...base, go: { kind: 'upTo', level: { kind: 'height', z: v } } };
  return { ...base, wallAngle: v };
}

function stockNumbers(s: Stock): Record<string, number> {
  const z = s.size;
  return {
    ...(z.kind !== 'box' ? { margin: z.margin } : { width: z.maxX - z.minX, length: z.maxY - z.minY, x: z.minX, y: z.minY }),
    ...(s.thickness.kind === 'custom' ? { thickness: s.thickness.t } : {}),
    safeZ: s.safeZ,
    ...(s.endAt ? { endX: s.endAt.x, endY: s.endAt.y, endZ: s.endAt.z } : {}),
  };
}

function setStock(s: Stock, key: string, v: number, expr?: string): Command {
  const z = s.size;
  let next: Stock = { ...s, exprs: without(s.exprs, key, expr) };
  if (key === 'safeZ') next = { ...next, safeZ: v };
  else if (s.endAt && key === 'endX') next = { ...next, endAt: { ...s.endAt, x: v } };
  else if (s.endAt && key === 'endY') next = { ...next, endAt: { ...s.endAt, y: v } };
  else if (s.endAt && key === 'endZ') next = { ...next, endAt: { ...s.endAt, z: v } };
  else if (key === 'thickness') next = { ...next, thickness: { kind: 'custom', t: v } };
  else if (z.kind !== 'box') next = { ...next, size: { ...z, margin: v } };
  else {
    const n = { ...stockNumbers(s), [key]: v } as Record<'x' | 'y' | 'width' | 'length', number>;
    next = { ...next, size: { kind: 'box', minX: n.x, minY: n.y, maxX: n.x + n.width, maxY: n.y + n.length } };
  }
  return { type: 'setStock', stock: next };
}

function toolpathNumbers(t: Toolpath): Record<string, number | undefined> {
  const pct = (v: number | undefined) => (v === undefined ? undefined : +(v * 100).toFixed(6));
  return {
    rpm: t.rpm,
    feed: t.feed,
    plunge: t.plunge,
    stepdown: t.stepdown,
    stepover: pct(t.stepover),
    tabs: t.op !== 'pocket' && t.op !== 'vcarve' && t.tabs > 0 ? t.tabs : undefined,
    // A V-carve has none of these boxes.
    leaveSides: t.op === 'vcarve' ? undefined : t.leaveSides,
    leaveBottom: t.op === 'vcarve' ? undefined : t.leaveBottom,
    rampAngle: t.op === 'vcarve' || t.plungeStraight ? undefined : t.rampAngle,
    'bottom.passes': t.bottomFinish?.passes,
    'bottom.leave': t.bottomFinish?.leave,
    'bottom.stepover': pct(t.bottomFinish?.stepover),
    'side.passes': t.sideFinish?.passes,
    'side.depth': t.sideFinish?.depth,
    'side.step': t.sideFinish?.step,
  };
}

/** `t` is the toolpath as saved; its equations must not be replaced by today's numbers. */
function setToolpath(t: Toolpath, key: string, typed: number, expr?: string): Command {
  const v = key.endsWith('stepover') ? typed / 100 : typed;
  const [group, field] = key.split('.');
  let patch: ToolpathPatch;
  if (group === 'bottom') patch = { bottomFinish: { ...t.bottomFinish!, [field!]: v } };
  else if (group === 'side') patch = { sideFinish: { ...t.sideFinish!, [field!]: v } };
  else patch = { [key]: v };
  return { type: 'updateToolpath', id: t.id, patch: { ...patch, exprs: { [key]: expr } } };
}

/**
 * Every number box in use, grouped by what it belongs to: patterns, the
 * dimensions and corners on the drawing, features,
 * stock, then toolpaths. `resolved` gives a toolpath with its equations worked
 * out, and what its depth equations come to.
 */
export function listParameters(doc: BilldDocument, resolved?: (t: Toolpath) => { toolpath: Toolpath; startDepth?: number; cutDepth?: number }): Parameter[] {
  const out: Parameter[] = [];
  const add = (id: string, owner: string, boxes: Boxes, numbers: Record<string, number | undefined>, exprs: Readonly<Record<string, string>> | undefined, model: boolean, set: (key: string, v: number, expr?: string) => Command) => {
    for (const [key, box] of Object.entries(boxes)) {
      const value = numbers[key];
      if (value === undefined) continue;
      const expr = exprs?.[key];
      out.push({ id: `${id}.${key}`, owner, label: box.label, kind: box.kind, value, ...(expr !== undefined ? { expr } : {}), model, set: (v, e) => set(key, v, e) });
    }
  };

  for (const p of doc.patterns) {
    const l = p.layout as unknown as Record<string, unknown>;
    const numbers = Object.fromEntries(Object.entries(l).filter((e): e is [string, number] => typeof e[1] === 'number'));
    add(p.id, p.name, PATTERN_BOXES, numbers, p.exprs, false, (key, v, expr) => {
      const layout: Record<string, unknown> = { ...l, [key]: v };
      // Typing a place for the centre lets go of the point it was on.
      if (key === 'x' || key === 'y') delete layout.pointId;
      return { type: 'updatePattern', id: p.id, layout: layout as unknown as PatternLayout, exprs: without(p.exprs, key, expr) };
    });
  }
  // Sizes on the drawing have no names of their own, so several of a kind are numbered.
  const count = new Map<string, number>();
  const drawn = (id: string, label: string, kind: BoxKind, value: number, expr: string | undefined, set: Parameter['set']) => {
    const n = (count.get(label) ?? 0) + 1;
    count.set(label, n);
    out.push({ id: `${id}.size`, owner: 'Drawing', label: `${label} ${n}`, kind, value, ...(expr !== undefined ? { expr } : {}), model: false, set });
  };
  for (const d of Object.values(doc.constraints)) {
    if (isDimension(d) && d.value !== null) drawn(d.id, DIMENSION_NAMES[d.kind], dimensionBox(d), d.value, d.expr, (value, expr) => ({ type: 'setDimension', id: d.id, value, ...(expr ? { expr } : {}) }));
  }
  for (const f of doc.fillets) {
    const by = byDiameter(f.kind) ? 2 : 1;
    drawn(f.id, CORNER_NAMES[f.kind], 'length', f.size * by, f.expr, (v, expr) => ({ type: 'setFillet', id: f.id, size: v / by, ...(expr ? { expr } : {}) }));
  }
  for (const s of doc.steps) add(s.id, s.name, STEP_BOXES, stepNumbers(s), s.exprs, false, (key, v, expr) => setStep(s, key, v, expr));
  const stock = doc.stock;
  if (stock) add('stock', doc.boards?.find((b) => b.setup === null)?.name ?? 'Stock', STOCK_BOXES, stockNumbers(stock), stock.exprs, false, (key, v, expr) => setStock(stock, key, v, expr));
  for (const t of doc.toolpaths) {
    const r = resolved?.(t);
    for (const [key, label] of [['startDepth', 'Start depth'], ['cutDepth', t.op === 'vcarve' ? 'Flat depth' : t.carve ? 'Max depth' : 'Cut depth']] as const) {
      const expr = t[`${key}Expr`];
      const value = expr === undefined ? t[key] : r?.[key];
      if (value === undefined && expr === undefined) continue;
      out.push({
        id: `${t.id}.${key}`,
        owner: t.name,
        label,
        kind: 'length',
        value: value ?? NaN,
        ...(expr !== undefined ? { expr } : {}),
        model: true,
        set: (v, e) => ({ type: 'updateToolpath', id: t.id, patch: { [key]: e ? undefined : v, [`${key}Expr`]: e, [`${key}Units`]: undefined } }),
      });
    }
    add(t.id, t.name, TOOLPATH_BOXES, toolpathNumbers(r?.toolpath ?? t), t.exprs, true, (key, v, expr) => setToolpath(t, key, v, expr));
  }
  return out;
}
