// Every equation in the job, and the numbers they work out to.
//
// A box that was given an equation keeps it in `exprs`, next to the plain
// number it works out to. Variables, steps and stock are brought up to date
// after every command (settleValues), so the code that builds the model only
// ever reads numbers. Toolpath equations can also use what the model holds
// (Pocket1.depth), so they are worked out when the toolpaths are planned
// (resolveToolpath).

import { byDiameter } from './fillets';
import { isDimension } from './constraints';
import type { BilldDocument, BuildStep, Constraint, CornerKind, Dimension, DimensionKind, Exprs, Pattern, PatternLayout, Stock, Toolpath } from './model';
import type { ToolpathSpec } from './camCommands';
import { checkStock, checkToolpath } from './camCommands';
import { evalBox, namesIn, ownerOf, plainName, renameIn, withUnits, type BoxKind, type NameLookup } from './expr';
import { checkSpec } from './stepCommands';
import { checkLayout, wholeCounts } from './patterns';
import { changeSetups, mapSame } from './setups';
import type { Units } from './units';
import { settleVariables, variableLookup } from './variables';

type Boxes = Readonly<Record<string, { readonly kind: BoxKind; readonly label: string }>>;

export const STEP_BOXES: Boxes = {
  d: { kind: 'length', label: 'Distance' },
  startZ: { kind: 'length', label: 'Start height' },
  toZ: { kind: 'length', label: 'To height' },
  wallAngle: { kind: 'number', label: 'Wall angle' },
};

export const STOCK_BOXES: Boxes = {
  margin: { kind: 'length', label: 'Margin' },
  width: { kind: 'length', label: 'Width (X)' },
  length: { kind: 'length', label: 'Depth (Y)' },
  x: { kind: 'length', label: 'Left X' },
  y: { kind: 'length', label: 'Front Y' },
  thickness: { kind: 'length', label: 'Thickness' },
  safeZ: { kind: 'length', label: 'Safe Z' },
  endX: { kind: 'length', label: 'End X' },
  endY: { kind: 'length', label: 'End Y' },
  endZ: { kind: 'length', label: 'End height' },
};

export const PATTERN_BOXES: Boxes = {
  cols: { kind: 'number', label: 'Columns' },
  dx: { kind: 'length', label: 'Column spacing' },
  rows: { kind: 'number', label: 'Rows' },
  dy: { kind: 'length', label: 'Row spacing' },
  angle: { kind: 'number', label: 'Angle' },
  count: { kind: 'number', label: 'Count' },
  x: { kind: 'length', label: 'Center X' },
  y: { kind: 'length', label: 'Center Y' },
  sweep: { kind: 'number', label: 'Angle' },
};

/** Percentages are typed as 40 and kept as 0.4. */
export const TOOLPATH_BOXES: Boxes = {
  rpm: { kind: 'number', label: 'Spindle' },
  feed: { kind: 'rate', label: 'Feed' },
  plunge: { kind: 'rate', label: 'Plunge' },
  stepdown: { kind: 'length', label: 'Pass depth' },
  stepover: { kind: 'number', label: 'Stepover' },
  tabs: { kind: 'number', label: 'Tabs' },
  leaveSides: { kind: 'length', label: 'Leave on sides' },
  leaveBottom: { kind: 'length', label: 'Leave on bottom' },
  rampAngle: { kind: 'number', label: 'Ramp angle' },
  'bottom.passes': { kind: 'number', label: 'Bottom finish passes' },
  'bottom.leave': { kind: 'length', label: 'Bottom finish depth' },
  'bottom.stepover': { kind: 'number', label: 'Bottom finish stepover' },
  'side.passes': { kind: 'number', label: 'Side finish passes' },
  'side.depth': { kind: 'length', label: 'Side finish depth' },
  'side.step': { kind: 'length', label: 'Side finish stepover' },
};

/** How sizes on the drawing are called. */
export const DIMENSION_NAMES: Readonly<Record<DimensionKind, string>> = {
  distance: 'Distance',
  distanceX: 'Horizontal distance',
  distanceY: 'Vertical distance',
  radius: 'Radius',
  diameter: 'Diameter',
  angle: 'Angle',
};
export const CORNER_NAMES: Readonly<Record<CornerKind, string>> = { fillet: 'Fillet', chamfer: 'Chamfer', dogbone: 'Dog bone', tbone: 'T-bone' };

export const dimensionBox = (d: Pick<Dimension, 'kind'>): BoxKind => (d.kind === 'angle' ? 'number' : 'length');

/** A dimension or corner whose equation now gives something else. */
export interface DrawnValue {
  readonly of: 'dimension' | 'corner';
  readonly id: string;
  readonly label: string;
  /** As the model keeps it: a bone's radius. */
  readonly value: number;
  readonly expr: string;
}

/** Sizes on the drawing that their equations have moved on from. settleDrawn puts them in. */
export function drawnValues(doc: BilldDocument): DrawnValue[] | string {
  const lookup = variableLookup(doc.variables);
  const out: DrawnValue[] = [];
  for (const d of Object.values(doc.constraints)) {
    if (!isDimension(d) || d.expr === undefined || d.value === null) continue;
    const label = DIMENSION_NAMES[d.kind];
    const value = evalBox(d.expr, dimensionBox(d), doc.units, lookup);
    if (typeof value === 'string') return `${label}: ${value}`;
    if (value !== d.value) out.push({ of: 'dimension', id: d.id, label, value, expr: d.expr });
  }
  for (const f of doc.fillets) {
    if (f.expr === undefined) continue;
    const label = CORNER_NAMES[f.kind];
    const typed = evalBox(f.expr, 'length', doc.units, lookup);
    if (typeof typed === 'string') return `${label}: ${typed}`;
    const value = byDiameter(f.kind) ? typed / 2 : typed;
    if (value !== f.size) out.push({ of: 'corner', id: f.id, label, value, expr: f.expr });
  }
  return out;
}

/** The numbers behind `exprs`, by box, or what is wrong with one. */
function numbers(exprs: Exprs, boxes: Boxes, units: Units, lookup: NameLookup): Record<string, number> | string {
  const out: Record<string, number> = {};
  for (const [key, text] of Object.entries(exprs)) {
    const box = boxes[key];
    if (!box) return `Unknown box ${key}`;
    const v = evalBox(text, box.kind, units, lookup);
    if (typeof v === 'string') return `${box.label}: ${v}`;
    out[key] = v;
  }
  return out;
}

/** The document with `change` made to every equation in it. `who` is what the equation belongs to. */
function mapExprs(doc: BilldDocument, change: (text: string, kind: BoxKind, who: string) => string): BilldDocument {
  const all = (exprs: Exprs, boxes: Boxes, who: string): Exprs =>
    Object.fromEntries(Object.entries(exprs).map(([k, t]) => [k, change(t, boxes[k]?.kind ?? 'length', who)]));
  const next = {
    ...doc,
    variables: doc.variables.map((v) => (v.expr === undefined ? v : { ...v, expr: change(v.expr, v.kind, v.name) })),
    constraints: Object.values(doc.constraints).some((c) => isDimension(c) && c.expr !== undefined)
      ? Object.fromEntries(Object.entries(doc.constraints).map(([id, c]): [string, Constraint] => [id, isDimension(c) && c.expr !== undefined ? { ...c, expr: change(c.expr, dimensionBox(c), 'a dimension') } : c]))
      : doc.constraints,
    fillets: doc.fillets.some((f) => f.expr !== undefined) ? doc.fillets.map((f) => (f.expr === undefined ? f : { ...f, expr: change(f.expr, 'length', `a ${CORNER_NAMES[f.kind].toLowerCase()}`) })) : doc.fillets,
    patterns: doc.patterns.map((p) => (p.exprs ? { ...p, exprs: all(p.exprs, PATTERN_BOXES, p.name) } : p)),
    steps: doc.steps.map((s) => (s.exprs ? { ...s, exprs: all(s.exprs, STEP_BOXES, s.name) } : s)),
  };
  return changeSetups(next, {
    stock: (s, name) => (s.exprs ? { ...s, exprs: all(s.exprs, STOCK_BOXES, name) } : s),
    toolpaths: (list) => mapSame(list, (t) => {
      if (!t.exprs && t.startDepthExpr === undefined && t.cutDepthExpr === undefined) return t;
      const depth = (key: 'startDepthExpr' | 'cutDepthExpr') => (t[key] === undefined ? {} : { [key]: change(t[key]!, 'length', t.name) });
      return { ...t, ...depth('startDepthExpr'), ...depth('cutDepthExpr'), ...(t.exprs ? { exprs: all(t.exprs, TOOLPATH_BOXES, t.name) } : {}) };
    }),
  });
}

/** Names of everything whose equations use the variable or step called `name`. */
export function whoUses(doc: BilldDocument, name: string): string[] {
  const n = plainName(name);
  const users = new Set<string>();
  mapExprs(doc, (text, _kind, who) => {
    if (namesIn(text).some((x) => ownerOf(x) === n)) users.add(who);
    return text;
  });
  return [...users];
}

export function renameEverywhere(doc: BilldDocument, from: string, to: string): BilldDocument {
  return mapExprs(doc, (text) => renameIn(text, from, to));
}

/** Writes the job's units into every equation, so changing units changes no sizes. */
export function unitsWritten(doc: BilldDocument): BilldDocument {
  const lookup = variableLookup(doc.variables);
  return mapExprs(depthUnitsWritten(doc), (text, kind) => withUnits(text, kind, doc.units, lookup));
}

/**
 * Files from before variables name the units of a depth equation beside it
 * (cutDepthUnits). This writes them into the equation, as everywhere else.
 */
export function depthUnitsWritten(doc: BilldDocument): BilldDocument {
  const lookup = variableLookup(doc.variables);
  const written = (text: string | undefined, units: Units | undefined) =>
    text === undefined || units === undefined || units === doc.units ? text : withUnits(text, 'length', units, lookup);
  const fix = (t: Toolpath): Toolpath => {
    if (!t.startDepthUnits && !t.cutDepthUnits) return t;
    const { startDepthUnits, cutDepthUnits, ...rest } = t;
    const start = written(t.startDepthExpr, startDepthUnits);
    const cut = written(t.cutDepthExpr, cutDepthUnits);
    return { ...rest, ...(start === undefined ? {} : { startDepthExpr: start }), ...(cut === undefined ? {} : { cutDepthExpr: cut }) };
  };
  return changeSetups(doc, { toolpaths: (list) => mapSame(list, fix) });
}

function settleStep(doc: BilldDocument, step: BuildStep, at: number, lookup: NameLookup): BuildStep | string {
  if (!step.exprs) return step;
  const n = numbers(step.exprs, STEP_BOXES, doc.units, lookup);
  if (typeof n === 'string') return `${step.name}: ${n}`;
  let { start, go } = step;
  if (n.startZ !== undefined && start.kind === 'height') start = { kind: 'height', z: n.startZ };
  if (n.d !== undefined && go.kind === 'distance') go = { kind: 'distance', d: n.d };
  if (n.toZ !== undefined && go.kind === 'upTo' && go.level.kind === 'height') go = { kind: 'upTo', level: { kind: 'height', z: n.toZ } };
  const next: BuildStep = { ...step, start, go, ...(n.wallAngle !== undefined ? { wallAngle: n.wallAngle } : {}) };
  // A step that was already pointing at something deleted stays red; only its numbers are checked here.
  const err = checkSpec(doc, next, at, step.id);
  return err && !checkSpec(doc, step, at, step.id) ? `${step.name}: ${err}` : next;
}

function settlePattern(doc: BilldDocument, p: Pattern, lookup: NameLookup): Pattern | string {
  if (!p.exprs) return p;
  const n = numbers(p.exprs, PATTERN_BOXES, doc.units, lookup);
  if (typeof n === 'string') return `${p.name}: ${n}`;
  const layout = wholeCounts({ ...p.layout, ...n } as PatternLayout, p.exprs);
  const was = p.layout as unknown as Record<string, unknown>;
  if (Object.entries(layout).every(([k, v]) => was[k] === v)) return p;
  const err = checkLayout(layout);
  return err ? `${p.name}: ${err}` : { ...p, layout };
}

function settleStock(doc: BilldDocument, stock: Stock, name: string, lookup: NameLookup): Stock | string {
  if (!stock.exprs) return stock;
  // Equations only stay for the boxes this stock has.
  const inUse = (k: string) => (k === 'thickness' ? stock.thickness.kind === 'custom' : k === 'safeZ' || (k.startsWith('end') ? !!stock.endAt : k === 'margin' ? stock.size.kind !== 'box' : stock.size.kind === 'box'));
  const exprs = Object.fromEntries(Object.entries(stock.exprs).filter(([k]) => inUse(k)));
  const n = numbers(exprs, STOCK_BOXES, doc.units, lookup);
  if (typeof n === 'string') return `${name}: ${n}`;
  let size = stock.size;
  if (size.kind !== 'box') size = { ...size, margin: n.margin ?? size.margin };
  else {
    const minX = n.x ?? size.minX;
    const minY = n.y ?? size.minY;
    size = { kind: 'box', minX, minY, maxX: minX + (n.width ?? size.maxX - size.minX), maxY: minY + (n.length ?? size.maxY - size.minY) };
  }
  const { exprs: _old, ...rest } = stock;
  const next: Stock = {
    ...rest,
    size,
    thickness: n.thickness !== undefined ? { kind: 'custom', t: n.thickness } : stock.thickness,
    safeZ: n.safeZ ?? stock.safeZ,
    ...(stock.endAt ? { endAt: { x: n.endX ?? stock.endAt.x, y: n.endY ?? stock.endAt.y, z: n.endZ ?? stock.endAt.z } } : {}),
    ...(Object.keys(exprs).length ? { exprs } : {}),
  };
  const err = checkStock(doc, next);
  return err && !checkStock(doc, stock) ? `${name}: ${err}` : next;
}

/** Brings every number that comes from a variable up to date, or says which one can't be. */
export function settleValues(doc: BilldDocument): BilldDocument | string {
  const variables = settleVariables(doc);
  if (typeof variables === 'string') return variables;
  const lookup = variableLookup(variables);
  let next = variables === doc.variables ? doc : { ...doc, variables };
  if (doc.patterns.some((p) => p.exprs)) {
    const patterns: Pattern[] = [];
    for (const p of doc.patterns) {
      const r = settlePattern(next, p, lookup);
      if (typeof r === 'string') return r;
      patterns.push(r);
    }
    // The same list when nothing changed, so the copies aren't made again.
    if (patterns.some((p, i) => p !== doc.patterns[i])) next = { ...next, patterns };
  }
  if (doc.steps.some((s) => s.exprs)) {
    const steps: BuildStep[] = [];
    for (const [i, s] of doc.steps.entries()) {
      const r = settleStep(next, s, i, lookup);
      if (typeof r === 'string') return r;
      steps.push(r);
    }
    next = { ...next, steps };
  }
  let error: string | null = null;
  const settled = changeSetups(next, {
    stock: (s, name) => {
      const r = settleStock(next, s, name, lookup);
      if (typeof r !== 'string') return r;
      error ??= r;
      return s;
    },
  });
  return error ?? settled;
}

/** A toolpath with its equations worked out, or what is wrong with one. */
export function resolveToolpath<T extends ToolpathSpec | Toolpath>(doc: BilldDocument, t: T, lookup: NameLookup): T | string {
  if (!t.exprs) return t;
  const n = numbers(t.exprs, TOOLPATH_BOXES, doc.units, lookup);
  if (typeof n === 'string') return n;
  const out: Record<string, unknown> = { ...t };
  const finish: Record<'bottom' | 'side', Record<string, number>> = { bottom: {}, side: {} };
  for (const [key, v] of Object.entries(n)) {
    const value = key.endsWith('stepover') ? v / 100 : v;
    const [group, field] = key.split('.');
    if (field) finish[group as 'bottom' | 'side'][field] = value;
    else out[key] = value;
  }
  if (t.bottomFinish) out.bottomFinish = { ...t.bottomFinish, ...finish.bottom };
  if (t.sideFinish) out.sideFinish = { ...t.sideFinish, ...finish.side };
  return checkToolpath(doc, out as Partial<Toolpath>) ?? (out as unknown as T);
}
