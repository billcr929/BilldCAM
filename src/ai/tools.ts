// What an AI can do in BilldCAM: draw, dimension and build, through the same
// commands the screen uses. tools.json lists the tools as the AI sees them.
//
// Nothing here can set up stock, change a toolpath's settings, or reach a
// file or G-code. Keep it that way: a new tool must not either.

import { findAreas } from '../core/areas';
import { applyCommand, isUndoable, type Command } from '../core/commands';
import { isDimension, type ConstraintKind } from '../core/constraints';
import { apply, mirrorAbout, rotateAbout, scaleAbout, translate, type Affine } from '../core/editCommands';
import { readBox, type BoxKind, type BoxValue } from '../core/expr';
import { byDiameter, sketchCorners } from '../core/fillets';
import type { Vec } from '../core/geometry';
import type { BilldDocument, BuildStep, CornerKind, DimensionKind, GeometricKind, Go, Level, PatternLayout, Profile, StartFrom, StepKind, TextSpec } from '../core/model';
import { mergeAdds, offsetSelection } from '../core/offset';
import { AREA, profilesFromSelection } from '../core/picks';
import { copyOf } from '../core/patterns';
import { chainFinder, findLoops, regionAt } from '../core/regions';
import type { AddCurves } from '../core/sketchCommands';
import { boundsOf, resolveCurve, sketchBounds } from '../core/sketchQuery';
import { buildModel } from '../core/solid';
import type { DocumentStore } from '../core/store';
import { wholeTexts } from '../core/textCommands';
import { variableLookup } from '../core/variables';
import { buildCommand, curveCommand } from '../views/tools';
import { checkArgs, type Schema } from './args';
import { cuttingChange } from './cutting';
import { describeDesign, describeShape, describeStep, shapeGroups, writer } from './describe';
import list from './tools.json';

export const TOOLS = list.tools as unknown as readonly { readonly name: string; readonly title: string; readonly inputSchema: Schema }[];

/** What goes back to the AI, in the shape MCP gives a tool's answer. */
export interface Answer {
  readonly content: readonly ({ readonly type: 'text'; readonly text: string } | { readonly type: 'image'; readonly data: string; readonly mimeType: string })[];
  readonly isError?: boolean;
}

/** What the app lends the tools: things that need the screen or the computer's fonts. */
export interface Host {
  /** Why nothing may change right now (an open dialog), or null. */
  blocked(): string | null;
  /** A PNG, base64. */
  picture(view: 'top' | '3d'): string | Promise<string>;
  /** The command that writes some text. `spec.font.family` may be empty for the usual font. */
  text(spec: TextSpec, id?: string): Promise<{ cmd: Command; missing: readonly string[] } | string>;
  /** Text settings a new text starts from. */
  newText(): TextSpec;
  /** Tells the user what a change did. `cutting` is what it changed about how the job is cut. */
  changed(what: string, cutting: readonly string[]): void;
}

/** Said to the AI as it is; nothing was changed. */
class Refused extends Error {}

type Num = number | string;
type Pair = readonly [Num, Num];

/** mm. No drawing comes near these; numbers past them slow the app down or blank it. */
const FARTHEST = 100_000;
const MAX_CURVES = 20_000;
const MAX_LETTERS = 500;

/** Commands tried out one after another, to be sent as one undo step. */
class Draft {
  doc: BilldDocument;
  readonly commands: Command[] = [];
  constructor(doc: BilldDocument) {
    this.doc = doc;
  }
  run(cmd: Command): void {
    const r = applyCommand(this.doc, cmd);
    if (!r.ok) throw new Refused(r.error);
    if (r.doc === this.doc) return;
    const count = Object.keys(r.doc.sketch.curves).length;
    if (count > MAX_CURVES && count > Object.keys(this.doc.sketch.curves).length) throw new Refused('That is too many shapes for one job');
    const b = r.doc.sketch === this.doc.sketch ? null : sketchBounds(r.doc);
    if (b && Math.max(-b.minX, -b.minY, b.maxX, b.maxY) > FARTHEST) throw new Refused('That reaches too far from the origin');
    this.doc = r.doc;
    this.commands.push(cmd);
  }

  read(v: Num, kind: BoxKind, what: string): BoxValue {
    const r = readBox(String(v), kind, this.doc.units, variableLookup(this.doc.variables));
    if (typeof r === 'string') throw new Refused(`${what}: ${r}`);
    if (Math.abs(r.value) > FARTHEST) throw new Refused(`${what} is too big`);
    return r;
  }
  len = (v: Num, what: string) => this.read(v, 'length', what).value;
  num = (v: Num, what: string) => this.read(v, 'number', what).value;
  point = (p: Pair, what: string): Vec => [this.len(p[0], `${what} x`), this.len(p[1], `${what} y`)];

  /** Curve ids for what the AI named: whole shapes, whole texts, or a layer. */
  curves(ids: readonly string[], whole = true): string[] {
    const { doc } = this;
    const out = new Set<string>();
    const chain = chainFinder(doc);
    for (const id of ids) {
      const text = doc.texts.find((t) => t.id === id);
      const layer = doc.layers.find((l) => l.id === id);
      if (Object.hasOwn(doc.sketch.curves, id)) for (const c of whole ? chain(id) : [id]) out.add(c);
      else if (text) for (const c of text.curves) out.add(c);
      else if (layer) {
        for (const c of Object.values(doc.sketch.curves)) if (c.layerId === id) out.add(c.id);
      } else throw new Refused(`There is no shape ${id}`);
    }
    if (out.size === 0) throw new Refused('Nothing is drawn there');
    return whole ? wholeTexts(doc, out) : [...out];
  }

  middle(ids: readonly string[]): Vec {
    const b = boundsOf(ids.map((id) => resolveCurve(this.doc.sketch, this.doc.sketch.curves[id]!)))!;
    return [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
  }

  step(name: string): BuildStep {
    const n = name.replace(/\s+/g, '').toLowerCase();
    const s = this.doc.steps.find((x) => x.id === name) ?? this.doc.steps.find((x) => x.name.replace(/\s+/g, '').toLowerCase() === n);
    if (!s) throw new Refused(`There is no feature ${name}`);
    return s;
  }
}

const need = <T>(v: T | undefined, what: string): T => {
  if (v === undefined) throw new Refused(`${what} is missing`);
  return v;
};

// ---- draw ----

interface ShapeArgs {
  kind: 'rectangle' | 'circle' | 'polygon' | 'slot' | 'path' | 'curve';
  at?: Pair;
  center?: Pair;
  width?: Num;
  height?: Num;
  corner_radius?: Num;
  diameter?: Num;
  sides?: number;
  across?: Num;
  angle?: Num;
  from?: Pair;
  to?: Pair;
  points?: { to: Pair; through?: Pair; c1?: Pair; c2?: Pair }[];
  closed?: boolean;
}

const ok = (cmd: AddCurves | string): AddCurves => {
  if (typeof cmd === 'string') throw new Refused(cmd);
  return cmd;
};
const moved = (cmd: AddCurves, m: Affine): AddCurves => ({ ...cmd, points: cmd.points.map((p) => ('id' in p ? p : (([x, y]) => ({ x, y }))(apply(m, [p.x, p.y])))) });

/** A slot: two lines joined by half circles. */
function slot([ax, ay]: Vec, [bx, by]: Vec, width: number): AddCurves {
  const l = Math.hypot(bx - ax, by - ay);
  if (!(l > 0)) throw new Refused('The slot has no length');
  if (!(width > 0)) throw new Refused('width must be more than zero');
  const [nx, ny] = [(-(by - ay) / l) * (width / 2), ((bx - ax) / l) * (width / 2)];
  return {
    type: 'addCurves',
    points: [{ x: ax, y: ay }, { x: bx, y: by }, { x: ax - nx, y: ay - ny }, { x: bx - nx, y: by - ny }, { x: bx + nx, y: by + ny }, { x: ax + nx, y: ay + ny }],
    curves: [
      { kind: 'line', a: 2, b: 3 },
      { kind: 'arc', center: 1, start: 3, end: 4 },
      { kind: 'line', a: 4, b: 5 },
      { kind: 'arc', center: 0, start: 5, end: 2 },
    ],
  };
}

function path(d: Draft, s: ShapeArgs): AddCurves {
  const pts = need(s.points, 'points');
  const at = pts.map((p, i) => d.point(p.to, `points[${i}].to`));
  if (s.kind === 'curve') return ok(curveCommand([...at, ...(s.closed ? [at[0]!] : [])].map((p) => ({ p }))));
  const parts: AddCurves[] = [];
  for (let i = 1; i < at.length; i++) {
    const { through, c1, c2 } = pts[i]!;
    const [a, b] = [at[i - 1]!, at[i]!];
    if (through) parts.push(ok(buildCommand('arc', [{ p: a }, { p: b }, { p: d.point(through, `points[${i}].through`) }])));
    else if (c1 || c2) {
      const h = [d.point(need(c1, `points[${i}].c1`), 'c1'), d.point(need(c2, `points[${i}].c2`), 'c2')] as const;
      parts.push({ type: 'addCurves', points: [a, h[0], h[1], b].map(([x, y]) => ({ x, y })), curves: [{ kind: 'bezier', a: 0, c1: 1, c2: 2, b: 3 }] });
    } else parts.push(ok(buildCommand('line', [{ p: a }, { p: b }])));
  }
  const [first, last] = [at[0]!, at[at.length - 1]!];
  if (s.closed && Math.hypot(first[0] - last[0], first[1] - last[1]) > 1e-9) parts.push(ok(buildCommand('line', [{ p: last }, { p: first }])));
  return mergeAdds(parts);
}

/** Curves to add, or for a shape that carries dimensions or corners, how to draw it once what came before is in place. */
function shapeOf(d: Draft, s: ShapeArgs): AddCurves | (() => void) {
  const addFresh = (cmd: AddCurves): string[] => {
    const before = d.doc.sketch.curves;
    d.run(cmd);
    return Object.keys(d.doc.sketch.curves).filter((id) => !Object.hasOwn(before, id));
  };
  /** A size typed as an equation with a variable stays on the drawing as a dimension. */
  const tie = (kind: DimensionKind, ref: string, v: BoxValue) => {
    if (v.expr === undefined) return;
    const had = new Set(Object.keys(d.doc.constraints));
    d.run({ type: 'addDimension', kind, refs: [ref], value: v.value, infer: true });
    const id = Object.values(d.doc.constraints).find((c) => !had.has(c.id) && isDimension(c))?.id;
    if (id) d.run({ type: 'setDimension', id, value: v.value, expr: v.expr });
  };
  const turn = (cmd: AddCurves, c: Vec) => (s.angle === undefined ? cmd : moved(cmd, rotateAbout(c, d.num(s.angle, 'angle'))));

  switch (s.kind) {
    case 'rectangle': {
      const w = d.read(need(s.width, 'width'), 'length', 'width');
      const h = d.read(need(s.height, 'height'), 'length', 'height');
      if (!(w.value > 0 && h.value > 0)) throw new Refused('width and height must be more than zero');
      if (!s.at === !s.center) throw new Refused('A rectangle needs at or center, not both');
      const c = s.center && d.point(s.center, 'center');
      const p: Vec = c ? [c[0] - w.value / 2, c[1] - h.value / 2] : d.point(s.at!, 'at');
      const cmd = turn(ok(buildCommand('rect', [{ p }, { p: [p[0] + w.value, p[1] + h.value] }])), [p[0] + w.value / 2, p[1] + h.value / 2]);
      if (w.expr === undefined && h.expr === undefined && s.corner_radius === undefined) return cmd;
      return () => {
        const ids = addFresh(cmd);
        tie('distance', ids[0]!, w);
        tie('distance', ids[1]!, h);
        if (s.corner_radius === undefined) return;
        const r = d.read(s.corner_radius, 'length', 'corner_radius');
        const lines = new Set(ids);
        const points = sketchCorners(d.doc).filter((k) => k.curveIds.every((id) => lines.has(id))).map((k) => k.pointId);
        if (r.value > 0) d.run({ type: 'addFillet', kind: 'fillet', size: r.value, ...(r.expr ? { expr: r.expr } : {}), points });
      };
    }
    case 'circle': {
      const c = d.point(need(s.center, 'center'), 'center');
      const v = d.read(need(s.diameter, 'diameter'), 'length', 'diameter');
      if (!(v.value > 0)) throw new Refused('diameter must be more than zero');
      const cmd: AddCurves = { type: 'addCurves', points: [{ x: c[0], y: c[1] }], curves: [{ kind: 'circle', center: 0, r: v.value / 2 }] };
      return v.expr === undefined ? cmd : () => tie('diameter', addFresh(cmd)[0]!, v);
    }
    case 'polygon': {
      const c = d.point(need(s.center, 'center'), 'center');
      const across = d.len(need(s.across, 'across'), 'across');
      if (!(across > 0)) throw new Refused('across must be more than zero');
      return turn(ok(buildCommand('poly', [{ p: c }, { p: [c[0] + across / 2, c[1]] }], { sides: need(s.sides, 'sides') })), c);
    }
    case 'slot':
      return slot(d.point(need(s.from, 'from'), 'from'), d.point(need(s.to, 'to'), 'to'), d.len(need(s.width, 'width'), 'width'));
    case 'path':
    case 'curve':
      return path(d, s);
  }
}

function draw(d: Draft, a: { layer?: string; shapes: ShapeArgs[] }): string {
  const active = d.doc.activeLayerId;
  if (a.layer !== undefined) toLayer(d, a.layer);
  const before = d.doc.sketch.curves;
  const naming = <T>(i: number, f: () => T): T => {
    try {
      return f();
    } catch (e) {
      if (e instanceof Refused && a.shapes.length > 1) throw new Refused(`shapes[${i}] (${a.shapes[i]!.kind}): ${e.message}. Nothing was drawn`);
      throw e;
    }
  };
  // Plain shapes in a row are added in one go: going through a big drawing again for each of them is slow.
  let waiting: { i: number; cmd: AddCurves }[] = [];
  const addWaiting = () => {
    const now = waiting;
    waiting = [];
    if (now.length === 0) return;
    try {
      d.run(mergeAdds(now.map((p) => p.cmd)));
    } catch {
      // One at a time, to say which one was wrong.
      for (const { i, cmd } of now) naming(i, () => d.run(cmd));
    }
  };
  a.shapes.forEach((s, i) => {
    const shape = naming(i, () => shapeOf(d, s));
    if (typeof shape !== 'function') return void waiting.push({ i, cmd: shape });
    addWaiting();
    naming(i, shape);
  });
  addWaiting();
  if (d.doc.activeLayerId !== active) d.run({ type: 'setActiveLayer', id: active });
  const made = shapeGroups(d.doc).filter((g) => g.ids.some((id) => !Object.hasOwn(before, id) && !copyOf(id)));
  return `Drew:\n${made.flatMap((g) => describeShape(d.doc, g)).join('\n')}`;
}

function toLayer(d: Draft, name: string): void {
  const l = d.doc.layers.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
  if (l) d.run({ type: 'setActiveLayer', id: l.id });
  else d.run({ type: 'addLayer', name });
}

// ---- the other tools ----

function transform(d: Draft, a: { shapes: string[]; action: string; by?: Pair; center?: Pair; angle?: Num; factor?: Num; flip?: string; distance?: Num }): string {
  const ids = d.curves(a.shapes);
  if (a.action === 'offset') {
    const before = d.doc.sketch.curves;
    d.run(ok(offsetSelection(d.doc, ids, findLoops(d.doc), d.len(need(a.distance, 'distance'), 'distance'), 'sharp')));
    const made = shapeGroups(d.doc).filter((g) => g.ids.some((id) => !Object.hasOwn(before, id) && !copyOf(id)));
    return `Drew:\n${made.flatMap((g) => describeShape(d.doc, g)).join('\n')}`;
  }
  const c = a.center ? d.point(a.center, 'center') : d.middle(ids);
  const m = (): Affine => {
    switch (a.action) {
      case 'move':
        return translate(...(d.point(need(a.by, 'by'), 'by') as [number, number]));
      case 'rotate':
        return rotateAbout(c, d.num(need(a.angle, 'angle'), 'angle'));
      case 'scale':
        return scaleAbout(c, d.num(need(a.factor, 'factor'), 'factor'));
      default:
        return mirrorAbout(c, need(a.flip, 'flip') === 'left-right' ? 'x' : 'y');
    }
  };
  d.run({ type: 'transformCurves', ids, m: m() });
  const picked = new Set(ids);
  const now = shapeGroups(d.doc).filter((g) => g.ids.some((id) => picked.has(id)));
  return `Done.\n${now.slice(0, 30).map((g) => describeShape(d.doc, g)[0]).join('\n')}`.trim();
}

function corners(d: Draft, a: { corners: string[]; kind: CornerKind | 'none'; size?: Num }): string {
  const shapes = a.corners.filter((id) => !Object.hasOwn(d.doc.sketch.points, id));
  const on = new Set(shapes.length ? d.curves(shapes) : []);
  const points = new Set(a.corners.filter((id) => Object.hasOwn(d.doc.sketch.points, id)));
  for (const k of sketchCorners(d.doc)) if (k.curveIds.every((id) => on.has(id))) points.add(k.pointId);
  if (points.size === 0) throw new Refused('No corners there');
  if (a.kind === 'none') {
    const had = d.doc.fillets.filter((f) => f.points.some((p) => points.has(p)));
    if (had.length === 0) throw new Refused('Those corners are sharp already');
    for (const f of had) d.run({ type: 'setFillet', id: f.id, points: f.points.filter((p) => !points.has(p)) });
    return 'Those corners are sharp again.';
  }
  const v = d.read(need(a.size, 'size'), 'length', 'size');
  d.run({ type: 'addFillet', kind: a.kind, size: byDiameter(a.kind) ? v.value / 2 : v.value, ...(v.expr ? { expr: v.expr } : {}), points: [...points] });
  return `Finished ${points.size} corner${points.size === 1 ? '' : 's'} (${d.doc.fillets[d.doc.fillets.length - 1]!.id}).`;
}

interface RepeatArgs {
  id?: string;
  shapes?: string[];
  columns?: Num;
  column_spacing?: Num;
  rows?: Num;
  row_spacing?: Num;
  count?: Num;
  center?: Pair;
  sweep?: Num;
}
function repeat(d: Draft, a: RepeatArgs): string {
  const old = a.id === undefined ? undefined : d.doc.patterns.find((p) => p.id === a.id || p.name === a.id);
  if (a.id !== undefined && !old) throw new Refused(`There is no pattern ${a.id}`);
  const grid = [a.columns, a.column_spacing, a.rows, a.row_spacing].some((v) => v !== undefined);
  const round = [a.count, a.center, a.sweep].some((v) => v !== undefined);
  if (grid && round) throw new Refused('Give rows and columns or a circle, not both');
  if (!grid && !round) throw new Refused('Give columns and rows, or count and center');
  const kind = grid ? 'grid' : 'circle';
  const was = old?.layout.kind === kind ? old : undefined;
  const exprs: Record<string, string> = { ...was?.exprs };
  const box = (key: string, v: Num | undefined, k: BoxKind, usual: number): number => {
    if (v === undefined) return ((was?.layout as unknown as Record<string, number>) ?? {})[key] ?? usual;
    const r = d.read(v, k, key);
    delete exprs[key];
    if (r.expr) exprs[key] = r.expr;
    return r.value;
  };
  let layout: PatternLayout;
  if (kind === 'grid') {
    const l = { cols: box('cols', a.columns, 'number', 1), dx: box('dx', a.column_spacing, 'length', 0), rows: box('rows', a.rows, 'number', 1), dy: box('dy', a.row_spacing, 'length', 0) };
    layout = { kind, ...l, angle: was?.layout.kind === 'grid' ? was.layout.angle : 0 };
  } else {
    const o = was?.layout.kind === 'circle' ? was.layout : undefined;
    if (!o && !a.center) throw new Refused('center is missing');
    layout = {
      kind,
      count: box('count', a.count, 'number', 1),
      x: box('x', a.center?.[0], 'length', 0),
      y: box('y', a.center?.[1], 'length', 0),
      ...(o?.pointId && !a.center ? { pointId: o.pointId } : {}),
      sweep: box('sweep', a.sweep, 'number', 360),
      turn: o?.turn ?? true,
    };
  }
  if (old) d.run({ type: 'updatePattern', id: old.id, layout, exprs });
  else d.run({ type: 'addPattern', ids: d.curves(need(a.shapes, 'shapes')), layout, exprs });
  const p = old ?? d.doc.patterns[d.doc.patterns.length - 1]!;
  return `${old ? 'Changed' : 'Made'} ${p.id} "${p.name}".`;
}

function dimension(d: Draft, a: { id?: string; kind?: DimensionKind; of?: string[]; size?: Num }): string {
  const read = (kind: DimensionKind) => (a.size === undefined ? undefined : d.read(a.size, kind === 'angle' ? 'number' : 'length', 'size'));
  if (a.id !== undefined) {
    const c = Object.hasOwn(d.doc.constraints, a.id) ? d.doc.constraints[a.id] : undefined;
    if (!c || !isDimension(c)) throw new Refused(`There is no dimension ${a.id}`);
    const v = need(read(c.kind), 'size');
    d.run({ type: 'setDimension', id: c.id, ...v });
    return `Changed ${c.id}.`;
  }
  const kind = need(a.kind, 'kind');
  const v = read(kind);
  const had = new Set(Object.keys(d.doc.constraints));
  d.run({ type: 'addDimension', kind, refs: need(a.of, 'of'), ...(v ? { value: v.value } : {}), infer: true });
  const id = Object.values(d.doc.constraints).find((c) => !had.has(c.id) && isDimension(c))!.id;
  if (v?.expr) d.run({ type: 'setDimension', id, value: v.value, expr: v.expr });
  return `Added dimension ${id}. The drawing may have moved to match.`;
}

function constrain(d: Draft, a: { kind: ConstraintKind; of: string[] }): string {
  const before = d.doc;
  d.run({ type: 'addConstraint', kind: a.kind as GeometricKind, refs: a.of, infer: true });
  return d.doc === before ? 'That already holds.' : 'Added. The drawing may have moved to match.';
}

function setVariable(d: Draft, a: { name: string; value: Num; kind?: 'length' | 'number' }): string {
  const old = d.doc.variables.find((v) => v.name.toLowerCase() === a.name.trim().toLowerCase());
  const rest = { text: String(a.value), ...(a.kind ? { kind: a.kind } : {}) };
  d.run(old ? { type: 'updateVariable', id: old.id, ...rest } : { type: 'addVariable', name: a.name, ...rest });
  const v = d.doc.variables.find((x) => x.name.toLowerCase() === a.name.trim().toLowerCase())!;
  const { len, n } = writer(d.doc);
  return `${v.name} = ${v.kind === 'length' ? `${len(v.value)} ${d.doc.units}` : n(v.value)}`;
}

interface BuildArgs {
  feature?: string;
  action?: StepKind;
  shapes?: string[];
  inside?: Pair[];
  start?: Num;
  distance?: Num;
  up_to?: Num;
  through?: boolean;
  wall_angle?: Num;
  name?: string;
  enabled?: boolean;
}
function build(d: Draft, a: BuildArgs): string {
  const old = a.feature === undefined ? undefined : d.step(a.feature);
  const kind = a.action ?? old?.kind;
  if (!kind) throw new Refused('action is missing');
  const exprs: Record<string, string> = {};
  const box = (key: string, v: Num, k: BoxKind, what: string) => {
    const r = d.read(v, k, what);
    if (r.expr) exprs[key] = r.expr;
    return r.value;
  };
  const level = (v: Num, key: string, what: string): Level => {
    const text = String(v).trim();
    const dot = text.lastIndexOf('.');
    const face = text.slice(dot + 1).trim().toLowerCase();
    if (dot > 0 && (face === 'top' || face === 'bottom')) return { kind: 'value', stepId: d.step(text.slice(0, dot)).id, value: face };
    return { kind: 'height', z: box(key, v, 'length', what) };
  };

  let profiles: readonly Profile[] | undefined;
  if (a.shapes || a.inside) {
    const areas = findAreas(d.doc);
    const picked = new Set(a.shapes ? d.curves(a.shapes) : []);
    for (const p of a.inside ?? []) {
      const r = regionAt(areas, d.point(p, 'inside'));
      if (!r) throw new Refused(`[${p.join(', ')}] isn't inside a closed area. read_design lists them`);
      picked.add(AREA + r.key);
    }
    profiles = profilesFromSelection(picked, findLoops(d.doc), areas, d.doc.texts);
    if (profiles.length === 0) throw new Refused('Those shapes are not closed on their own. Close them, or use inside with a point in the area');
  }

  let start: StartFrom | undefined;
  if (a.start !== undefined) {
    const word = typeof a.start === 'string' ? a.start.trim().toLowerCase() : '';
    start = word === 'sketch' || word === 'top' ? { kind: word } : level(a.start, 'startZ', 'start');
  }
  if ([a.distance, a.up_to, a.through || undefined].filter((v) => v !== undefined).length > 1) throw new Refused('Give one of distance, up_to and through');
  let go: Go | undefined;
  if (a.through) go = { kind: 'through' };
  else if (a.up_to !== undefined) go = { kind: 'upTo', level: level(a.up_to, 'toZ', 'up_to') };
  else if (a.distance !== undefined) go = { kind: 'distance', d: box('d', a.distance, 'length', 'distance') };
  const wallAngle = a.wall_angle === undefined ? undefined : box('wallAngle', a.wall_angle, 'number', 'wall_angle');

  const was = old && buildModel(d.doc).steps.find((s) => s.id === old.id)?.error;
  if (!old) {
    if (!profiles) throw new Refused('Give shapes or inside');
    if (!go) throw new Refused('Give distance, up_to or through');
    d.run({ type: 'addStep', kind, profiles, start: start ?? { kind: kind === 'extrude' ? 'sketch' : 'top' }, go, ...(wallAngle !== undefined ? { wallAngle } : {}), exprs });
  } else if (a.action || profiles || start || go || wallAngle !== undefined) {
    d.run({ type: 'updateStep', id: old.id, kind, ...(profiles ? { profiles } : {}), ...(start ? { start } : {}), ...(go ? { go } : {}), ...(wallAngle !== undefined ? { wallAngle } : {}), exprs });
  }
  const id = old?.id ?? d.doc.steps[d.doc.steps.length - 1]!.id;
  if (a.name !== undefined) d.run({ type: 'renameStep', id, name: a.name });
  if (a.enabled !== undefined) d.run({ type: 'setStepEnabled', id, enabled: a.enabled });
  const model = buildModel(d.doc);
  const wrong = model.steps.find((s) => s.id === id)?.error;
  // A change may leave a feature as wrong as it was, but not make it so.
  if (wrong && !was) throw new Refused(wrong);
  return `${old ? 'Changed' : 'Built'}:\n${describeStep(d.doc, d.doc.steps.find((s) => s.id === id)!, model)}`;
}

function setLayer(d: Draft, a: { name: string; rename?: string; color?: string; visible?: boolean; locked?: boolean; active?: boolean }): string {
  const active = d.doc.activeLayerId;
  toLayer(d, a.name);
  const id = d.doc.activeLayerId;
  if (!a.active && active !== id) d.run({ type: 'setActiveLayer', id: active });
  if (a.rename !== undefined) d.run({ type: 'renameLayer', id, name: a.rename });
  if (a.color !== undefined) d.run({ type: 'setLayerColor', id, color: a.color });
  if (a.visible !== undefined) d.run({ type: 'setLayerVisible', id, visible: a.visible });
  if (a.locked !== undefined) d.run({ type: 'setLayerLocked', id, locked: a.locked });
  return `Layer ${id} "${d.doc.layers.find((l) => l.id === id)!.name}" is set.`;
}

function remove(d: Draft, a: { ids: string[]; only_these_curves?: boolean }): string {
  const { doc } = d;
  const shapes: string[] = [];
  const rules: string[] = [];
  const rest: Command[] = [];
  for (const id of new Set(a.ids)) {
    const step = doc.steps.find((s) => s.id === id || s.name === id);
    const variable = doc.variables.find((v) => v.id === id || v.name === id);
    if (Object.hasOwn(doc.sketch.curves, id) || doc.texts.some((t) => t.id === id)) shapes.push(id);
    else if (Object.hasOwn(doc.constraints, id)) rules.push(id);
    else if (step) rest.push({ type: 'deleteStep', id: step.id });
    else if (doc.fillets.some((f) => f.id === id)) rest.push({ type: 'deleteFillet', id });
    else if (doc.patterns.some((p) => p.id === id)) rest.push({ type: 'deletePattern', id, keep: false });
    else if (variable) rest.push({ type: 'deleteVariable', id: variable.id });
    else if (doc.layers.some((l) => l.id === id)) throw new Refused('Layers are deleted by the user; name the shapes on it instead');
    else throw new Refused(`There is no ${id}`);
  }
  // Worked out before anything goes, so a variable can be deleted along with what uses it.
  const curves = shapes.length ? d.curves(shapes, !a.only_these_curves) : [];
  const last = (c: Command) => (c.type === 'deleteVariable' ? 1 : 0);
  if (rules.length) d.run({ type: 'deleteConstraints', ids: rules });
  rest.sort((x, y) => last(x) - last(y));
  for (const c of rest.filter((c) => !last(c))) d.run(c);
  const left = curves.filter((id) => Object.hasOwn(d.doc.sketch.curves, id));
  if (left.length) d.run({ type: 'deleteCurves', ids: left });
  for (const c of rest.filter(last)) d.run(c);
  const broken = buildModel(d.doc).steps.filter((s) => s.error).map((s) => d.doc.steps.find((x) => x.id === s.id)!.name);
  return `Deleted.${broken.length ? ` These features no longer work: ${broken.join(', ')}.` : ''}`;
}

const ANCHOR: Readonly<Record<string, number>> = { left: 0, right: 1, bottom: 0, top: 1 };

interface TextArgs {
  id?: string;
  text?: string;
  font?: string;
  style?: string;
  height?: Num;
  at?: Pair;
  anchor?: string;
  align?: TextSpec['align'];
  angle?: Num;
  letter_spacing?: Num;
  line_spacing?: number;
}
async function writeText(d: Draft, a: TextArgs, host: Host): Promise<string> {
  const old = a.id === undefined ? undefined : d.doc.texts.find((t) => t.id === a.id);
  if (a.id !== undefined && !old) throw new Refused(`There is no text ${a.id}`);
  const { id: _id, curves: _curves, ...was } = old ?? { ...host.newText(), id: '', curves: [] };
  const words = a.anchor?.split(' ') ?? [];
  const spec: TextSpec = {
    ...was,
    text: a.text ?? old?.text ?? need(undefined as string | undefined, 'text'),
    font: { family: a.font ?? was.font.family, style: a.style ?? (a.font ? 'Regular' : was.font.style) },
    height: a.height === undefined ? was.height : d.len(a.height, 'height'),
    at: a.at ? (([x, y]) => ({ x, y }))(d.point(a.at, 'at')) : was.at,
    anchor: a.anchor
      ? { fx: ANCHOR[words.find((w) => w === 'left' || w === 'right') ?? ''] ?? 0.5, fy: ANCHOR[words.find((w) => w === 'top' || w === 'bottom') ?? ''] ?? 0.5 }
      : was.anchor,
    align: a.align ?? was.align,
    angle: a.angle === undefined ? was.angle : d.num(a.angle, 'angle'),
    letterSpacing: a.letter_spacing === undefined ? was.letterSpacing : d.len(a.letter_spacing, 'letter_spacing'),
    lineSpacing: a.line_spacing ?? was.lineSpacing,
  };
  if (spec.text.length > MAX_LETTERS) throw new Refused(`Text can have up to ${MAX_LETTERS} letters`);
  const r = await host.text(spec, old?.id);
  if (typeof r === 'string') throw new Refused(r);
  d.run(r.cmd);
  const t = old ? d.doc.texts.find((x) => x.id === old.id)! : d.doc.texts[d.doc.texts.length - 1]!;
  const b = boundsOf(t.curves.map((id) => resolveCurve(d.doc.sketch, d.doc.sketch.curves[id]!)))!;
  const { at } = writer(d.doc);
  return `${old ? 'Changed' : 'Wrote'} ${t.id} in ${t.font.family} ${t.font.style}, from ${at([b.minX, b.minY])} to ${at([b.maxX, b.maxY])}.${r.missing.length ? ` The font has no ${r.missing.join(' ')}; left out.` : ''}`;
}

const say = (text: string, isError = false): Answer => ({ content: [{ type: 'text', text }], ...(isError ? { isError } : {}) });

/** One AI at work on the job in `store`. */
const some = (list: readonly string[], most = 10) => (list.length > most ? [...list.slice(0, most), `and ${list.length - most} more`] : list);
const cuttingLines = (follows: readonly string[]) => (follows.length ? ['This also changed what will be cut. Tell the user:', ...some(follows).map((f) => `- ${f}`)] : []);

/** The first thing an answer names, on one line, for the user's list of what was done. */
function inShort(text: string): string {
  const lines = text.split('\n');
  const named = lines.filter((l) => l.startsWith('- '));
  const first = (named[0]?.slice(2) ?? lines[0]!).slice(0, 160);
  return named.length > 1 ? `${first}, and ${named.length - 1} more` : first;
}

export class AiTools {
  private readonly store: DocumentStore;
  private readonly host: Host;
  /** The job as the AI last left or read it. */
  private seen: BilldDocument | null = null;
  /** How many of its own changes in a row it can undo, and the job right after the last one. */
  private own = 0;
  private after: BilldDocument | null = null;
  private otherJob = false;

  constructor(store: DocumentStore, host: Host) {
    this.store = store;
    this.host = host;
  }

  /** The user opened or started another job: what the AI knows about the last one no longer counts. */
  jobReplaced(): void {
    if (this.seen) this.otherJob = true;
    this.own = 0;
  }

  /** Run one tool. Never throws; what went wrong is in the answer. */
  async call(name: string, args: unknown): Promise<Answer> {
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) return say(`There is no tool ${String(name).slice(0, 60)}`, true);
    const a = args ?? {};
    const wrong = checkArgs(a, tool.inputSchema);
    if (wrong) return say(wrong, true);
    try {
      return await this.run(name, a as never);
    } catch (e) {
      if (!(e instanceof Refused)) console.error(e);
      return say(e instanceof Refused ? e.message : `That didn't work: ${e instanceof Error ? e.message : String(e)}`, true);
    }
  }

  private async run(name: string, a: never): Promise<Answer> {
    const doc = this.store.getDocument();
    if (name === 'read_design') {
      const { shapes } = a as { shapes?: string[] };
      const text = describeDesign(doc, shapes && new Set(new Draft(doc).curves(shapes)));
      this.seen = doc;
      this.otherJob = false;
      return say(text);
    }
    if (name === 'look') {
      const { view = 'top' } = a as { view?: 'top' | '3d' };
      if (view === '3d' && doc.steps.length === 0) throw new Refused('Nothing is built in 3D yet');
      return { content: [{ type: 'image', data: await this.host.picture(view), mimeType: 'image/png' }] };
    }

    const blocked = this.host.blocked();
    if (blocked) throw new Refused(blocked);
    if (this.otherJob) throw new Refused('The user has opened a different job. Call read_design before changing it');
    if (name === 'undo') {
      if (this.own === 0 || doc !== this.after) throw new Refused('Your last change is not the latest one any more, so only the user can undo it');
      this.store.undo();
      this.own--;
      this.after = this.seen = this.store.getDocument();
      const { follows } = cuttingChange(doc, this.after);
      this.host.changed('', follows);
      return say(['Undone.', ...cuttingLines(follows)].join('\n'));
    }

    const d = new Draft(doc);
    const text = name === 'write_text' ? await writeText(d, a, this.host) : CHANGES[name]!(d, a);
    if (d.commands.length === 0) return say(`${text}\nNothing changed.`);
    // Reading a font takes a moment; the user may have done something meanwhile.
    if (this.store.getDocument() !== doc) throw new Refused('The user changed the drawing at the same moment. Try again');
    const cutting = cuttingChange(doc, d.doc);
    if (cutting.own.length) throw new Refused(`That would change how the job is cut, which only the user can do. ${some(cutting.own).join('; ')}`);
    const others = this.seen !== null && this.seen !== doc;
    const cmd: Command = d.commands.length === 1 ? d.commands[0]! : { type: 'batch', commands: d.commands };
    const err = this.store.dispatch(cmd);
    if (err) throw new Refused(err);
    // Showing or hiding a layer is no undo step of its own.
    this.own = (doc === this.after ? this.own : 0) + (isUndoable(cmd) ? 1 : 0);
    this.after = this.seen = this.store.getDocument();
    this.host.changed(inShort(text), cutting.follows);
    const all = [text, ...cuttingLines(cutting.follows)].join('\n');
    return say(others ? `${all}\nThe user has also changed the design since you last looked; read_design shows it as it is now.` : all);
  }
}

const CHANGES: Readonly<Record<string, (d: Draft, a: never) => string>> = {
  draw,
  transform,
  finish_corners: corners,
  repeat,
  dimension,
  constrain,
  set_variable: setVariable,
  build,
  set_layer: setLayer,
  delete: remove,
};
