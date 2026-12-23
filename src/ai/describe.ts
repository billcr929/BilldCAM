// The design as text, for an AI to read. Everything comes from the document
// each time; nothing is kept here.

import { findAreas } from '../core/areas';
import { isDimension, measure } from '../core/constraints';
import { byDiameter, finishedSketch } from '../core/fillets';
import { CORNER_NAMES } from '../core/formulas';
import { distToSegment, type Vec } from '../core/geometry';
import type { BilldDocument, BuildStep, Level, SketchCurve, StartFrom } from '../core/model';
import { copyOf } from '../core/patterns';
import { chainFinder, insidePoint, regionArea, regionContains, type Region } from '../core/regions';
import { boundsOf, resolveCurve } from '../core/sketchQuery';
import { buildModel } from '../core/solid';
import { fromMm } from '../core/units';
import { curveEnds } from '../core/model';

/** Shapes with more curves than this are summed up unless asked for by id. */
const FULL = 12;
const MAX_SHAPES = 150;
const MAX_AREAS = 80;
const MAX_LINES = 1500;

const quote = (s: string) => JSON.stringify(s.length > 200 ? `${s.slice(0, 200)}…` : s);

/** Lengths and points in the job's units, short enough to read and fine enough to use again. */
export function writer(doc: BilldDocument) {
  const n = (v: number) => String(Number(v.toFixed(4)));
  const len = (mm: number) => n(fromMm(mm, doc.units));
  const at = (p: Vec) => `(${len(p[0])}, ${len(p[1])})`;
  return { n, len, at };
}

export interface ShapeGroup {
  readonly ids: readonly string[];
  readonly closed: boolean;
}

/** Curves gathered into connected shapes, in drawing order. Lettering is left out: it is listed as text. */
export function shapeGroups(doc: BilldDocument): ShapeGroup[] {
  const seen = new Set(doc.texts.flatMap((t) => t.curves));
  const out: ShapeGroup[] = [];
  const chain = chainFinder(doc);
  for (const id of Object.keys(doc.sketch.curves)) {
    if (seen.has(id)) continue;
    // A chain stops where more than two curves meet, so what is left of it later starts a group of its own.
    const ids = chain(id).filter((c) => !seen.has(c));
    for (const c of ids) seen.add(c);
    out.push({ ids, closed: isClosed(doc, ids) });
  }
  return out;
}

function isClosed(doc: BilldDocument, ids: readonly string[]): boolean {
  const ends = new Map<string, number>();
  for (const id of ids) for (const p of curveEnds(doc.sketch.curves[id]!) ?? []) ends.set(p, (ends.get(p) ?? 0) + 1);
  return [...ends.values()].every((k) => k % 2 === 0);
}

function curveLine(doc: BilldDocument, c: SketchCurve): string {
  const { len, at } = writer(doc);
  const p = (id: string) => `${id} ${at([doc.sketch.points[id]!.x, doc.sketch.points[id]!.y])}`;
  switch (c.kind) {
    case 'line':
      return `${c.id} line ${p(c.a)} to ${p(c.b)}`;
    case 'circle':
      return `${c.id} circle, middle ${p(c.center)}, diameter ${len(2 * c.r)}`;
    case 'arc': {
      const r = resolveCurve(doc.sketch, c);
      return `${c.id} arc ${p(c.start)} counter-clockwise to ${p(c.end)}, middle ${p(c.center)}, radius ${r.kind === 'arc' ? len(r.r) : ''}`;
    }
    case 'bezier':
      return `${c.id} Bézier ${p(c.a)} to ${p(c.b)}, handles ${p(c.c1)}, ${p(c.c2)}`;
  }
}

/** One shape: a summing-up line, then its curves when there are few or `full` asks for them. */
export function describeShape(doc: BilldDocument, g: ShapeGroup, full = false): string[] {
  const { len, at } = writer(doc);
  const curves = g.ids.map((id) => doc.sketch.curves[id]!);
  const b = boundsOf(curves.map((c) => resolveCurve(doc.sketch, c)));
  const layer = doc.layers.find((l) => l.id === curves[0]!.layerId);
  const copy = copyOf(curves[0]!.id);
  const size = b ? `${len(b.maxX - b.minX)} x ${len(b.maxY - b.minY)}, from ${at([b.minX, b.minY])} to ${at([b.maxX, b.maxY])}` : '';
  const head = `- ${curves[0]!.id}: ${g.closed ? 'closed' : 'open'}, ${size}, layer ${quote(layer?.name ?? '')}${copy ? `, copy made by ${copy.pattern}` : ''}`;
  if (!full && (curves.length > FULL || copy)) return [`${head}, ${curves.length} curve${curves.length === 1 ? '' : 's'}`];
  return [head, ...curves.map((c) => `    ${curveLine(doc, c)}`)];
}

/** A point well inside an area, clear of its edges, that still lies in it once rounded for reading. */
export function pointInside(r: Region): Vec {
  const xs = r.outer.polygon.map((p) => p[0]);
  const ys = r.outer.polygon.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const loops = [r.outer.polygon, ...r.holes.map((h) => h.polygon)];
  let best: Vec | null = null;
  let room = 0;
  const N = 16;
  for (let i = 0; i < N; i++)
    for (let j = 0; j < N; j++) {
      const p: Vec = [x0 + ((i + 0.5) / N) * (x1 - x0), y0 + ((j + 0.5) / N) * (y1 - y0)];
      if (!regionContains(r, p)) continue;
      let d = Infinity;
      for (const l of loops) for (let k = 0; k < l.length && d > room; k++) d = Math.min(d, distToSegment(p, l[k]!, l[(k + 1) % l.length]!));
      if (d > room) [best, room] = [p, d];
    }
  return best ?? insidePoint(r.outer);
}

function level(doc: BilldDocument, l: StartFrom | Level): string {
  if (l.kind === 'sketch' || l.kind === 'top') return l.kind;
  if (l.kind === 'height') return `height ${writer(doc).len(l.z)}`;
  return `${doc.steps.find((s) => s.id === l.stepId)?.name ?? 'a feature that is gone'}.${l.value}`;
}

/** One feature: what it does and where it came out. */
export function describeStep(doc: BilldDocument, s: BuildStep, model = buildModel(doc)): string {
  const { len, n } = writer(doc);
  const r = model.steps.find((x) => x.id === s.id);
  const go = s.go.kind === 'through' ? 'all the way through' : s.go.kind === 'distance' ? `by ${s.exprs?.d ? `${s.exprs.d} = ` : ''}${len(s.go.d)}` : `to ${level(doc, s.go.level)}`;
  const angle = s.kind === 'carve' ? `, walls at ${n(s.wallAngle ?? 0)}°` : '';
  const from = s.side === 'bottom' ? ' (from underneath)' : '';
  const came = r?.error ? `. WRONG: ${r.error}` : r && r.top !== null && r.bottom !== null ? `. Top ${len(r.top)}, bottom ${len(r.bottom)}` : '';
  return `- ${s.id} ${quote(s.name)}: ${s.kind}${from} from ${level(doc, s.start)} ${go}${angle}${s.enabled ? '' : ' (off)'}${came}`;
}

export function describeDesign(doc: BilldDocument, only?: ReadonlySet<string>): string {
  const { len, n, at } = writer(doc);
  const groups = shapeGroups(doc);
  if (only) {
    const texts = [...only].filter((id) => !groups.some((g) => g.ids.includes(id)) && doc.sketch.curves[id]);
    const lines = groups.filter((g) => g.ids.some((id) => only.has(id))).flatMap((g) => describeShape(doc, g, true));
    return cut([...lines, ...texts.map((id) => `    ${curveLine(doc, doc.sketch.curves[id]!)}`)]);
  }
  const out: string[] = [`Units: ${doc.units === 'in' ? 'inches' : 'millimetres'}. The sketch lies at height 0.`];
  const list = (title: string, lines: readonly string[]) => lines.length && out.push('', title, ...lines);

  const st = doc.stock;
  out.push(st ? `Stock is set up by the user${st.thickness.kind === 'custom' ? `, ${len(st.thickness.t)} thick` : ''}; ${doc.toolpaths.length} toolpath${doc.toolpaths.length === 1 ? '' : 's'}.` : 'No stock set up yet; that is up to the user and not needed for drawing.');
  if (doc.reliefs?.length || doc.inlays?.length) out.push(`Also in the job, not changeable here: ${doc.reliefs?.length ?? 0} imported 3D models, ${doc.inlays?.length ?? 0} inlays.`);

  list('Layers:', doc.layers.map((l) => `- ${l.id} ${quote(l.name)} ${l.color}${l.id === doc.activeLayerId ? ', active' : ''}${l.visible ? '' : ', hidden'}${l.locked ? ', locked' : ''}`));
  list('Variables:', doc.variables.map((v) => `- ${v.id} ${v.name} = ${v.expr ? `${v.expr} = ` : ''}${v.kind === 'length' ? len(v.value) : `${n(v.value)} (plain number)`}`));

  list('Shapes:', groups.slice(0, MAX_SHAPES).flatMap((g) => describeShape(doc, g)));
  if (groups.length > MAX_SHAPES) out.push(`… and ${groups.length - MAX_SHAPES} more shapes`);
  if (groups.length === 0) out.push('', 'Nothing is drawn yet.');

  const lettering = new Map(doc.texts.flatMap((t) => t.curves.map((id) => [id, t.id] as const)));
  const textOf = (r: Region) => r.outer.curveIds.map((id) => lettering.get(id)).find((t) => t !== undefined);
  const all = findAreas(doc);
  const areas = all.filter((r) => textOf(r) === undefined);
  // The middle of an O: cut along with what is round the letters when they are to stand proud.
  const holes = new Set(all.filter((r) => textOf(r) !== undefined).flatMap((r) => r.holes.map((h) => h.key)));
  const openings = all.filter((r) => holes.has(r.outer.key)).map((r) => ({ text: textOf(r), at: pointInside(r) }));
  const perUnit = fromMm(1, doc.units) ** 2;
  list('Closed areas, by a point inside each (for build):', areas.slice(0, MAX_AREAS).map((r) => `- [${at(pointInside(r)).slice(1, -1)}] area ${n(regionArea(r) * perUnit)}, bounded by ${r.outer.curveIds.slice(0, 4).join(', ')}${r.outer.curveIds.length > 4 ? '…' : ''}${r.holes.length ? `, with ${r.holes.length} left out inside it` : ''}`));
  if (areas.length > MAX_AREAS) out.push(`… and ${areas.length - MAX_AREAS} more areas`);

  list('Text:', doc.texts.map((t) => {
    const b = boundsOf(t.curves.flatMap((id) => (doc.sketch.curves[id] ? [resolveCurve(doc.sketch, doc.sketch.curves[id]!)] : [])));
    const inside = openings.filter((o) => o.text === t.id).slice(0, MAX_AREAS);
    return `- ${t.id} ${quote(t.text)}: ${t.font.family} ${t.font.style}, capitals ${len(t.height)} high${b ? `, box ${at([b.minX, b.minY])} to ${at([b.maxX, b.maxY])}` : ''}${inside.length ? `. Openings inside its letters: ${inside.map((o) => `[${at(o.at).slice(1, -1)}]`).join(', ')}` : ''}`;
  }));
  const model = buildModel(doc);
  list('Features built in 3D, in order:', doc.steps.map((s) => describeStep(doc, s, model)));
  list('Patterns:', doc.patterns.map((p) => {
    const l = p.layout;
    return `- ${p.id} ${quote(p.name)} of ${p.sources.slice(0, 3).join(', ')}${p.sources.length > 3 ? '…' : ''}: ${l.kind === 'grid' ? `${l.cols} columns ${len(l.dx)} apart, ${l.rows} rows ${len(l.dy)} apart${l.angle ? `, turned ${n(l.angle)}°` : ''}` : `${l.count} around ${at([l.x, l.y])} over ${n(l.sweep)}°`}`;
  }));
  list('Corners:', doc.fillets.map((f) => `- ${f.id} ${CORNER_NAMES[f.kind]} ${f.expr ? `${f.expr} = ` : ''}${len(byDiameter(f.kind) ? 2 * f.size : f.size)} at ${f.points.join(', ')}`));
  list('Dimensions and constraints:', Object.values(doc.constraints).map((c) => {
    if (!isDimension(c)) return `- ${c.id} ${c.kind} ${c.refs.join(', ')}`;
    const v = c.value ?? measure(doc.sketch, c);
    return `- ${c.id} ${c.kind} of ${c.refs.join(', ')}: ${c.expr ? `${c.expr} = ` : ''}${c.kind === 'angle' ? `${n(v)}°` : len(v)}${c.value === null ? ' (only shown)' : ''}`;
  }));

  const wrong = [
    ...finishedSketch(doc).problems.map((p) => `- Corner ${p.pointId}: ${p.reason}`),
    ...groups.filter((g) => !g.closed).slice(0, 20).map((g) => `- ${g.ids[0]} is open, so it can't be built or pocketed`),
  ];
  list('To check:', wrong);
  return cut(out);
}

const cut = (lines: string[]) => (lines.length > MAX_LINES ? [...lines.slice(0, MAX_LINES), `… ${lines.length - MAX_LINES} more lines left out`] : lines).join('\n');
