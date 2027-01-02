// Finished corners: fillets, chamfers, dog bones and T-bones. The sketch
// itself keeps its sharp corners; this works out the finished outline from
// them each time. So a size can be changed or taken off at any point, one
// fillet can cover many corners, and dimensions keep measuring to the true
// corners.

import { add, angleOf, ccwSweep, cross, dist, dot, mul, polar, sub, TAU, type Vec } from './geometry';
import { curveEnds, curvePointIds, findLayer, type BilldDocument, type CornerKind, type Fillet, type Sketch, type SketchCurve, type SketchPoint } from './model';
import { MIN_LENGTH } from './sketchCommands';

export type FilletCommand =
  /** One size on every corner given. A corner that already has a fillet moves to the new one. */
  | { readonly type: 'addFillet'; readonly kind: CornerKind; readonly size: number; readonly expr?: string; readonly into?: Fillet['into']; readonly points: readonly string[] }
  /** Change the size or kind, or replace the list of corners. A size given without `expr` drops the equation. */
  | { readonly type: 'setFillet'; readonly id: string; readonly kind?: CornerKind; readonly size?: number; readonly expr?: string; readonly into?: Fillet['into']; readonly points?: readonly string[] }
  | { readonly type: 'deleteFillet'; readonly id: string };

/** Dog bones and T-bones are given by the bit's diameter, and kept as its radius. */
export const byDiameter = (kind: CornerKind): boolean => kind === 'dogbone' || kind === 'tbone';

export interface CornerProblem {
  readonly filletId: string;
  readonly pointId: string;
  readonly reason: string;
}

export interface FinishedSketch {
  /** The outline as it will be cut. Curves keep their ids; a corner's own curve is named `F1:P2`, plus `F1:P2:a` and `F1:P2:b` where it needs straight runs too. */
  readonly sketch: Sketch;
  /** For each corner curve, the fillet and corner it comes from and the two curves it joins. */
  readonly corners: ReadonlyMap<string, { readonly filletId: string; readonly pointId: string; readonly joins: readonly [string, string] }>;
  /** Curves with nothing left between two corners, as in a slot with round ends. */
  readonly usedUp: ReadonlySet<string>;
  /** Corners left sharp because the size doesn't fit there any more. */
  readonly problems: readonly CornerProblem[];
}

const cache = new WeakMap<Sketch, { fillets: readonly Fillet[]; result: FinishedSketch }>();

export function finishedSketch(doc: Pick<BilldDocument, 'sketch' | 'fillets'>): FinishedSketch {
  const hit = cache.get(doc.sketch);
  if (hit && hit.fillets === doc.fillets) return hit.result;
  const result = finish(doc.sketch, doc.fillets);
  cache.set(doc.sketch, { fillets: doc.fillets, result });
  return result;
}

const TOO_BIG = 'Too big for this corner';
const NEAR = 1e-6; // mm

function finish(sketch: Sketch, fillets: readonly Fillet[]): FinishedSketch {
  const none: FinishedSketch = { sketch, corners: new Map(), usedUp: new Set(), problems: [] };
  if (fillets.length === 0) return none;

  const byPoint = new Map<string, SketchCurve[]>();
  for (const c of Object.values(sketch.curves)) for (const p of curveEnds(c) ?? []) byPoint.set(p, [...(byPoint.get(p) ?? []), c]);

  const corners = new Map<string, { filletId: string; pointId: string; joins: readonly [string, string] }>();
  const problems: CornerProblem[] = [];
  /** How much each curve has lost at each of its ends: curve id, then corner point id. */
  const lost = new Map<string, Map<string, { length: number; to: string }>>();
  const points: Record<string, SketchPoint> = { ...sketch.points };
  const curves: Record<string, SketchCurve> = { ...sketch.curves };

  for (const f of fillets) {
    for (const pointId of f.points) {
      const bad = (reason: string) => problems.push({ filletId: f.id, pointId, reason });
      const meet = byPoint.get(pointId) ?? [];
      if (meet.length !== 2 || meet[0] === meet[1]) {
        bad('A corner needs exactly two lines');
        continue;
      }
      const [ca, cb] = meet as [SketchCurve, SketchCurve];
      if (ca.kind === 'bezier' || cb.kind === 'bezier') {
        bad('Only lines and arcs can be rounded');
        continue;
      }
      const [a, b] = [walkFrom(sketch, ca, pointId), walkFrom(sketch, cb, pointId)];
      const cut = cutFor(f, a, b);
      if (typeof cut === 'string') {
        bad(cut);
        continue;
      }
      const left = (c: SketchCurve, path: Path, use: number) => path.length - use - [...(lost.get(c.id)?.values() ?? [])].reduce((s, l) => s + l.length, 0);
      const [la, lb] = [left(ca, a, cut.sa), left(cb, b, cut.sb)];
      if (la < -NEAR || lb < -NEAR) {
        bad(TOO_BIG);
        continue;
      }
      // Where the new curve meets each side. If nothing is left of a side, share the point the other corner made.
      const touch = (c: SketchCurve, rest: number, p: Vec): string => {
        const other = [...(lost.get(c.id)?.values() ?? [])][0];
        if (rest < NEAR && other) return other.to;
        const id = `${pointId}:${c.id}`;
        points[id] = { id, x: p[0], y: p[1] };
        return id;
      };
      const [ta, tb] = [touch(ca, la, cut.a), touch(cb, lb, cut.b)];
      for (const [c, length, to] of [[ca, cut.sa, ta], [cb, cut.sb, tb]] as const) {
        if (!lost.has(c.id)) lost.set(c.id, new Map());
        lost.get(c.id)!.set(pointId, { length, to });
      }
      const id = `${f.id}:${pointId}`;
      const own = (curve: SketchCurve) => {
        curves[curve.id] = curve;
        corners.set(curve.id, { filletId: f.id, pointId, joins: [ca.id, cb.id] });
      };
      if (cut.arc) {
        // A straight run between a side and the arc, where the arc doesn't reach the side itself.
        const run = (end: 'a' | 'b', side: string, p: Vec | undefined): string => {
          if (!p) return side;
          const mid = `${id}:${end}`;
          points[mid] = { id: mid, x: p[0], y: p[1] };
          own({ id: mid, layerId: ca.layerId, kind: 'line', a: side, b: mid });
          return mid;
        };
        const [ea, eb] = [run('a', ta, cut.arc.from), run('b', tb, cut.arc.to)];
        const center = `${id}:c`;
        points[center] = { id: center, x: cut.arc.center[0], y: cut.arc.center[1] };
        own({ id, layerId: ca.layerId, kind: 'arc', center, start: cut.arc.ccw ? ea : eb, end: cut.arc.ccw ? eb : ea });
      } else own({ id, layerId: ca.layerId, kind: 'line', a: ta, b: tb });
    }
  }

  const usedUp = new Set<string>();
  for (const [id, ends] of lost) {
    const c = curves[id]!;
    const now = (p: string) => ends.get(p)?.to ?? p;
    if (c.kind === 'line') curves[id] = { ...c, a: now(c.a), b: now(c.b) };
    else if (c.kind === 'arc') curves[id] = { ...c, start: now(c.start), end: now(c.end) };
    const e = curveEnds(curves[id]!)!;
    const gone = e[0] === e[1] || dist(xy(points, e[0]), xy(points, e[1])) < NEAR;
    if (gone && walkFrom(sketch, c, curveEnds(c)![0]).length - [...ends.values()].reduce((s, l) => s + l.length, 0) < NEAR) {
      usedUp.add(id);
      delete curves[id];
    }
  }
  const used = new Set(Object.values(curves).flatMap(curvePointIds));
  for (const id of Object.keys(points)) if (!used.has(id)) delete points[id];
  return { sketch: { points, curves }, corners, usedUp, problems };
}

const xy = (points: Readonly<Record<string, SketchPoint>>, id: string): Vec => [points[id]!.x, points[id]!.y];

/** A line or arc walked away from the corner. */
interface Path {
  readonly length: number;
  /** Set for arcs. `turn` is 1 when walking away from the corner goes counter-clockwise. */
  readonly arc: { readonly center: Vec; readonly r: number; readonly turn: 1 | -1 } | null;
  readonly from: Vec;
  /** Direction walked, `s` mm from the corner. */
  dir(s: number): Vec;
  at(s: number): Vec;
}

function walkFrom(sketch: Sketch, c: SketchCurve, corner: string): Path {
  const from = xy(sketch.points, corner);
  if (c.kind === 'line') {
    const to = xy(sketch.points, c.a === corner ? c.b : c.a);
    const length = dist(from, to);
    const d = mul(sub(to, from), 1 / length);
    return { length, arc: null, from, dir: () => d, at: (s) => add(from, mul(d, s)) };
  }
  if (c.kind !== 'arc') throw new Error(`${c.id} is not a line or arc`);
  const center = xy(sketch.points, c.center);
  const r = dist(center, xy(sketch.points, c.start));
  const sweep = ccwSweep(angleOf(center, xy(sketch.points, c.start)), angleOf(center, xy(sketch.points, c.end)));
  const turn = c.start === corner ? 1 : -1;
  const a0 = angleOf(center, from);
  const angle = (s: number) => a0 + (turn * s) / r;
  return {
    length: r * sweep,
    arc: { center, r, turn },
    from,
    dir: (s) => [-turn * Math.sin(angle(s)), turn * Math.cos(angle(s))],
    at: (s) => polar(center, r, angle(s)),
  };
}

interface Cut {
  /** Where it leaves each side, and how much of each side that takes away. */
  readonly a: Vec;
  readonly b: Vec;
  readonly sa: number;
  readonly sb: number;
  readonly arc: {
    readonly center: Vec;
    /** Runs counter-clockwise from a to b. */
    readonly ccw: boolean;
    /** Where the arc itself starts and ends, when a straight run joins it to that side. */
    readonly from?: Vec;
    readonly to?: Vec;
  } | null;
}

/**
 * mm a relief is wider than the bit on each side, under a thousandth of an
 * inch. Without it the bit's path is pinched to nothing just short of the
 * corner, and a toolpath stops about 0.1 mm early.
 */
export const BIT_ROOM = 0.02;

function cutFor(f: Fillet, a: Path, b: Path): Cut | string {
  if (Math.abs(cross(a.dir(0), b.dir(0))) < 1e-6) return 'The lines already meet smoothly';
  switch (f.kind) {
    case 'fillet':
      return round(a, b, f.size);
    case 'chamfer':
      return chamfer(a, b, f.size);
    case 'dogbone':
      return dogbone(a, b, f.size + BIT_ROOM);
    case 'tbone':
      return tbone(a, b, f.size + BIT_ROOM, f.into ?? 'long');
  }
}

/** Out along the line that halves the corner, until the bit's edge reaches the corner itself. */
function dogbone(a: Path, b: Path, r: number): Cut | string {
  const [u, v] = [a.dir(0), b.dir(0)];
  const mid: Vec = [u[0] + v[0], u[1] + v[1]];
  const d = mul(mid, 1 / Math.hypot(mid[0], mid[1]));
  const center = add(a.from, mul(d, r));
  const [ea, eb] = [leaves(a, center, r, d), leaves(b, center, r, d)];
  return ea && eb ? relief(center, d, ea, eb) : TOO_BIG;
}

/** Along one side, touching it, until the bit's edge reaches the corner. That side keeps its line; the other is cut into. */
function tbone(a: Path, b: Path, r: number, into: 'long' | 'short'): Cut | string {
  const along = sideAlong(a, b, into);
  if (!along) return 'A T-bone needs a straight side';
  const [p, q] = along === 'a' ? [a, b] : [b, a];
  const d = p.dir(0);
  const w = q.dir(0);
  const left: Vec = [-d[1], d[0]];
  const n = mul(left, dot(left, w) < 0 ? -1 : 1);
  const center = add(p.from, mul(n, r));
  const e = leaves(q, center, r, d);
  if (!e || 2 * (r - BIT_ROOM) > p.length + NEAR) return TOO_BIG;
  const start: Exit = { s: 0, p: p.from };
  return along === 'a' ? relief(center, d, start, e) : relief(center, d, e, start);
}

/** The side a T-bone runs along: a straight one, so that the other, `into`, is the one it cuts into. */
function sideAlong(a: Path, b: Path, into: 'long' | 'short'): 'a' | 'b' | null {
  if (a.arc && b.arc) return null;
  if (a.arc) return 'b';
  if (b.arc) return 'a';
  const [longer, shorter] = Math.abs(a.length - b.length) > NEAR ? (a.length > b.length ? (['a', 'b'] as const) : (['b', 'a'] as const)) : upright(a, b);
  return into === 'long' ? shorter : longer;
}

/** Sides of the same length: the more upright one counts as the longer, so all corners of a square match. */
const upright = (a: Path, b: Path) => (Math.abs(a.dir(0)[1]) >= Math.abs(b.dir(0)[1]) ? (['a', 'b'] as const) : (['b', 'a'] as const));

interface Exit {
  /** How far along the side, and where. */
  readonly s: number;
  readonly p: Vec;
  /** Set when it comes out of the straight part of the sweep: where that meets the arc. */
  readonly arcAt?: Vec;
}

/**
 * Where a side comes out of the space a bit sweeps as it moves into the corner
 * along -d and stops at `center`: half a circle at the end, with a straight
 * run back along d on each side of it.
 */
function leaves(side: Path, center: Vec, r: number, d: Vec): Exit | null {
  const n: Vec = [-d[1], d[0]];
  const track: Track = side.arc ? { center: side.arc.center, r: side.arc.r } : { p: side.from, d: side.dir(0) };
  let best: Exit | null = null;
  const take = (p: Vec, arcAt?: Vec) => {
    const s = nearest(side, p);
    if (s !== null && (!best || s < best.s)) best = { s, p, ...(arcAt ? { arcAt } : {}) };
  };
  for (const p of crossings(track, { center, r })) if (dot(sub(p, center), d) <= MIN_LENGTH) take(p);
  for (const k of [r, -r]) {
    const edge = add(center, mul(n, k));
    // Within MIN_LENGTH of the arc's end there is no straight run worth having; the circle above covers it.
    for (const p of crossings(track, { p: edge, d })) if (dot(sub(p, edge), d) > MIN_LENGTH) take(p, edge);
  }
  return best;
}

function relief(center: Vec, d: Vec, a: Exit, b: Exit): Cut {
  const ccw = cross(sub(a.arcAt ?? a.p, center), mul(d, -1)) > 0;
  return { a: a.p, b: b.p, sa: a.s, sb: b.s, arc: { center, ccw, ...(a.arcAt ? { from: a.arcAt } : {}), ...(b.arcAt ? { to: b.arcAt } : {}) } };
}

function chamfer(a: Path, b: Path, size: number): Cut | string {
  if (size > a.length + NEAR || size > b.length + NEAR) return TOO_BIG;
  const [p, q] = [a.at(size), b.at(size)];
  if (dist(p, q) < MIN_LENGTH) return 'The lines already meet smoothly';
  return { a: p, b: q, sa: size, sb: size, arc: null };
}

/**
 * The arc of radius r that touches both sides: its centre is r away from each,
 * so it is where the two sides, moved over by r, cross.
 */
function round(a: Path, b: Path, r: number): Cut | string {
  let best: Cut | null = null;
  for (const pa of moved(a, r)) {
    for (const pb of moved(b, r)) {
      for (const center of crossings(pa, pb)) {
        const [sa, sb] = [nearest(a, center), nearest(b, center)];
        if (sa === null || sb === null) continue;
        const [ta, tb] = [a.at(sa), b.at(sb)];
        // Coming in along a and going out along b, the arc must carry on in the same direction at both ends.
        const [din, dout] = [mul(a.dir(sa), -1), b.dir(sb)];
        const ccw = cross(din, sub(center, ta)) > 0;
        if (ccw !== cross(dout, sub(center, tb)) > 0) continue;
        if (!best || sa + sb < best.sa + best.sb) best = { a: ta, b: tb, sa, sb, arc: { center, ccw } };
      }
    }
  }
  return best ?? TOO_BIG;
}

type Track = { readonly p: Vec; readonly d: Vec } | { readonly center: Vec; readonly r: number };

function moved(path: Path, r: number): Track[] {
  if (path.arc) return [path.arc.r + r, path.arc.r - r].filter((x) => Math.abs(x) > MIN_LENGTH).map((x) => ({ center: path.arc!.center, r: Math.abs(x) }));
  const d = path.dir(0);
  const n: Vec = [-d[1], d[0]];
  return [r, -r].map((x) => ({ p: add(path.from, mul(n, x)), d }));
}

function crossings(s: Track, t: Track): Vec[] {
  if ('d' in s && 'd' in t) {
    const den = cross(s.d, t.d);
    return Math.abs(den) < 1e-12 ? [] : [add(s.p, mul(s.d, cross(sub(t.p, s.p), t.d) / den))];
  }
  if ('d' in t) return crossings(t, s);
  if ('d' in s) {
    const c = t as Extract<Track, { center: Vec }>;
    const m = dot(sub(c.center, s.p), s.d);
    const foot = add(s.p, mul(s.d, m));
    const h2 = c.r * c.r - dist(foot, c.center) ** 2;
    if (h2 < -NEAR) return [];
    const h = Math.sqrt(Math.max(0, h2));
    return [add(foot, mul(s.d, h)), add(foot, mul(s.d, -h))];
  }
  const c = t as Extract<Track, { center: Vec }>;
  const d = dist(s.center, c.center);
  if (d < 1e-9) return [];
  const m = (s.r * s.r - c.r * c.r + d * d) / (2 * d);
  const h2 = s.r * s.r - m * m;
  if (h2 < -NEAR) return [];
  const h = Math.sqrt(Math.max(0, h2));
  const u = mul(sub(c.center, s.center), 1 / d);
  const foot = add(s.center, mul(u, m));
  return [add(foot, mul([-u[1], u[0]], h)), add(foot, mul([u[1], -u[0]], h))];
}

/** How far along the path the point nearest to p is, or null when that is off either end. */
function nearest(path: Path, p: Vec): number | null {
  let s: number;
  if (path.arc) {
    const { center, r, turn } = path.arc;
    const t = turn * (angleOf(center, p) - angleOf(center, path.from));
    s = r * (((t % TAU) + TAU) % TAU);
  } else s = dot(sub(p, path.from), path.dir(0));
  if (s <= NEAR || s > path.length + NEAR) return null;
  return Math.min(s, path.length);
}

/** Corners that can be finished: two lines or arcs that meet at an angle, on layers that are shown and not locked. */
export function sketchCorners(doc: BilldDocument): { readonly pointId: string; readonly p: Vec; readonly curveIds: readonly [string, string] }[] {
  const ok = new Set(doc.layers.filter((l) => l.visible && !l.locked).map((l) => l.id));
  const meet = new Map<string, SketchCurve[]>();
  for (const c of Object.values(doc.sketch.curves)) for (const p of curveEnds(c) ?? []) meet.set(p, [...(meet.get(p) ?? []), c]);
  const out: { pointId: string; p: Vec; curveIds: [string, string] }[] = [];
  for (const [pointId, [a, b, more]] of meet) {
    if (!a || !b || more || a === b || a.kind === 'bezier' || b.kind === 'bezier' || !ok.has(a.layerId) || !ok.has(b.layerId)) continue;
    if (Math.abs(cross(walkFrom(doc.sketch, a, pointId).dir(0), walkFrom(doc.sketch, b, pointId).dir(0))) < 1e-6) continue;
    out.push({ pointId, p: xy(doc.sketch.points, pointId), curveIds: [a.id, b.id] });
  }
  return out;
}

// ---- commands ----

type Result = { ok: true; doc: BilldDocument } | { ok: false; error: string };

export function applyFilletCommand(doc: BilldDocument, cmd: FilletCommand): Result {
  if (cmd.type === 'addFillet') {
    if (cmd.points.length === 0) return { ok: false, error: 'No corners picked' };
    const id = `F${doc.nextId}`;
    return put({ ...doc, nextId: doc.nextId + 1 }, { id, kind: cmd.kind, size: cmd.size, ...(cmd.expr ? { expr: cmd.expr } : {}), ...(cmd.into ? { into: cmd.into } : {}), points: [...new Set(cmd.points)] }, doc);
  }
  const f = doc.fillets.find((x) => x.id === cmd.id);
  if (!f) return { ok: false, error: `No fillet ${cmd.id}` };
  if (cmd.type === 'deleteFillet' || cmd.points?.length === 0) {
    const locked = lockedAt(doc, f.points);
    return locked ? { ok: false, error: locked } : { ok: true, doc: { ...doc, fillets: doc.fillets.filter((x) => x.id !== f.id) } };
  }
  const into = cmd.into ?? f.into;
  const kind = cmd.kind ?? f.kind;
  // An equation for a radius isn't one for a diameter.
  const expr = cmd.size !== undefined ? cmd.expr : byDiameter(kind) === byDiameter(f.kind) ? f.expr : undefined;
  const next: Fillet = { id: f.id, kind, size: cmd.size ?? f.size, ...(expr ? { expr } : {}), ...(into ? { into } : {}), points: cmd.points ? [...new Set(cmd.points)] : f.points };
  return put(doc, next, doc);
}

function put(doc: BilldDocument, f: Fillet, before: BilldDocument): Result {
  if (!Number.isFinite(f.size) || f.size < MIN_LENGTH) return { ok: false, error: 'Size must be more than zero' };
  for (const p of f.points) if (!Object.hasOwn(doc.sketch.points, p)) return { ok: false, error: `No point ${p}` };
  const old = doc.fillets.find((x) => x.id === f.id);
  const locked = lockedAt(doc, [...f.points, ...(old?.points ?? [])]);
  if (locked) return { ok: false, error: locked };

  const mine = new Set(f.points);
  const others = doc.fillets.map((x) => (x.id === f.id ? f : x.points.some((p) => mine.has(p)) ? { ...x, points: x.points.filter((p) => !mine.has(p)) } : x));
  const fillets = (old ? others : [...others, f]).filter((x) => x.points.length > 0);
  const next = { ...doc, fillets };
  // Refuse if it breaks a corner that was fine. Corners that already didn't fit may stay that way.
  const was = new Set(finishedSketch(before).problems.map((p) => p.pointId));
  const broken = finishedSketch(next).problems.find((p) => !was.has(p.pointId));
  return broken ? { ok: false, error: broken.reason } : { ok: true, doc: next };
}

function lockedAt(doc: BilldDocument, points: readonly string[]): string | null {
  const at = new Set(points);
  for (const c of Object.values(doc.sketch.curves)) {
    const l = findLayer(doc, c.layerId);
    if (l?.locked && (curveEnds(c) ?? []).some((p) => at.has(p))) return `${l.name} is locked`;
  }
  return null;
}
