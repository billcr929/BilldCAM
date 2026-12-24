// Areas: the closed spaces between sketch lines, which can be clicked and
// later extruded, pocketed or carved. Worked out from the sketch whenever it
// changes; never stored.
//
// A loop is a closed chain of curves: a circle, or lines and arcs joined at
// shared points that enclose a face (found by walking the joined curves,
// always turning as far right as possible). An area is a loop minus the loops
// directly inside it, so two circles one inside the other make a ring and a
// disc, as in the coaster.
//
// These are shapes as drawn: curves that cross without sharing a point don't
// split each other here. areas.ts splits them.

import { finishedSketch } from './fillets';
import { angleOf, dist, distToSegment, inBox, sub, type Box, type Vec } from './geometry';
import { remember } from './memo';
import { curveEnds, type BilldDocument } from './model';
import { curvePolyline, resolveCurve, visibleCurves, type ResolvedCurve } from './sketchQuery';

export interface Loop {
  /**
   * Stable name: the loop's curve ids, sorted. Corner fillets go by the curves
   * they join, so rounding a corner doesn't lose what was built on the shape.
   */
  readonly key: string;
  /** The sketch curves it runs along; not the arcs that fillets add. */
  readonly curveIds: readonly string[];
  /** Counter-clockwise outline, for drawing and inside tests. */
  readonly polygon: readonly Vec[];
  /** mm², always positive. */
  readonly area: number;
}

export interface Region {
  readonly key: string;
  readonly outer: Loop;
  readonly holes: readonly Loop[];
}

const TOL = 0.005; // mm, outline accuracy

interface HalfEdge {
  curveId: string;
  from: string;
  to: string;
  /** Points from `from` to `to`. */
  pts: readonly Vec[];
  /** Direction it leaves `from`, radians. */
  angle: number;
  twin: number;
  used: boolean;
}

export function signedArea(poly: readonly Vec[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

export function pointInPolygon(p: Vec, poly: readonly Vec[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** Leaving direction, measured a little way along the curve so tangent curves still sort apart. */
function leaveAngle(pts: readonly Vec[]): number {
  const start = pts[0]!;
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += dist(pts[i - 1]!, pts[i]!);
  const reach = Math.max(total * 0.02, 1e-6);
  let walked = 0;
  for (let i = 1; i < pts.length; i++) {
    walked += dist(pts[i - 1]!, pts[i]!);
    if (walked >= reach || i === pts.length - 1) return angleOf(start, pts[i]!);
  }
  return angleOf(start, pts[pts.length - 1]!);
}

function endpoints(doc: BilldDocument, c: ResolvedCurve): [string, string] | null {
  const raw = finishedSketch(doc).sketch.curves[c.id];
  return raw ? curveEnds(raw) : null;
}

/**
 * The closed shape at a click: one whose outline is within `tol`, else the
 * smallest one around the point.
 */
export function loopAt(loops: readonly Loop[], p: Vec, tol: number): Loop | undefined {
  const near = (poly: readonly Vec[]) => poly.some((a, i) => distToSegment(p, a, poly[(i + 1) % poly.length]!) <= tol);
  const smallest = (ls: Loop[]) => ls.sort((a, b) => a.area - b.area)[0];
  return smallest(loops.filter((l) => near(l.polygon))) ?? smallest(loops.filter((l) => pointInPolygon(p, l.polygon)));
}

/** Closed loops on the shown layers, or on every layer (`all`) for building, which ignores hiding. */
export function findLoops(doc: BilldDocument, all = false): Loop[] {
  // A list of its own each time, so the caller can sort it.
  return Object.isFrozen(doc.sketch) ? [...knownLoops(doc, all)] : loopsIn(doc, all);
}

/** What finding shapes depends on: the lines, the finished corners, and unless it is `all` of them, which layers are shown. */
export const shapesDependOn = (doc: BilldDocument, all = false): readonly unknown[] => [doc.sketch, doc.fillets, all ? null : doc.layers];

const knownLoops = remember(6, shapesDependOn, loopsIn);

function loopsIn(doc: BilldDocument, all: boolean): Loop[] {
  const { sketch, corners } = finishedSketch(doc);
  const curves = all ? Object.values(sketch.curves).map((c) => resolveCurve(sketch, c)) : visibleCurves(doc);
  const loops: Loop[] = [];

  // Circles close on themselves.
  for (const c of curves) {
    if (c.kind !== 'circle') continue;
    const poly = curvePolyline(c, TOL).slice(0, -1);
    loops.push({ key: c.id, curveIds: [c.id], polygon: poly, area: Math.abs(signedArea(poly)) });
  }

  // Lines and arcs: a graph on shared points. Drop dead ends first.
  let edges = curves.filter((c) => c.kind !== 'circle').map((c) => ({ c, ends: endpoints(doc, c)! }));
  for (;;) {
    const degree = new Map<string, number>();
    for (const e of edges) for (const p of e.ends) degree.set(p, (degree.get(p) ?? 0) + 1);
    const kept = edges.filter((e) => e.ends[0] === e.ends[1] || ((degree.get(e.ends[0]) ?? 0) > 1 && (degree.get(e.ends[1]) ?? 0) > 1));
    if (kept.length === edges.length) break;
    edges = kept;
  }

  const half: HalfEdge[] = [];
  for (const { c, ends } of edges) {
    const pts = curvePolyline(c, TOL);
    const back = [...pts].reverse();
    const i = half.length;
    half.push({ curveId: c.id, from: ends[0], to: ends[1], pts, angle: leaveAngle(pts), twin: i + 1, used: false });
    half.push({ curveId: c.id, from: ends[1], to: ends[0], pts: back, angle: leaveAngle(back), twin: i, used: false });
  }
  // Outgoing half-edges at each point, sorted counter-clockwise.
  const out = new Map<string, number[]>();
  half.forEach((h, i) => out.set(h.from, [...(out.get(h.from) ?? []), i]));
  // Lines drawn on top of each other (two rectangles snapped side by side) leave
  // both ends the same way. Keep them in opposite order at their two ends, so each
  // shape gets one of them.
  const order = (a: number, b: number) => {
    const [p, q] = [half[a]!, half[b]!];
    const d = p.angle - q.angle;
    if (Math.abs(d) > 1e-9 || p.to !== q.to) return d;
    return p.from < p.to ? a - b : b - a;
  };
  for (const list of out.values()) list.sort(order);

  for (let start = 0; start < half.length; start++) {
    if (half[start]!.used) continue;
    const face: number[] = [];
    let h = start;
    let guard = 0;
    while (!half[h]!.used && guard++ < half.length + 1) {
      half[h]!.used = true;
      face.push(h);
      // At the far end, take the edge just clockwise of the way we came in: the face stays on the left.
      const list = out.get(half[h]!.to)!;
      const k = list.indexOf(half[h]!.twin);
      h = list[(k - 1 + list.length) % list.length]!;
    }
    if (h !== start) continue; // not a clean loop
    const poly: Vec[] = [];
    for (const i of face) poly.push(...half[i]!.pts.slice(0, -1));
    const area = signedArea(poly);
    if (area <= 1e-9) continue; // the outside of a group of curves
    const ids = face.map((i) => half[i]!.curveId);
    const names = corners.size ? [...new Set(ids.flatMap((id) => corners.get(id)?.joins ?? [id]))] : ids;
    loops.push({ key: [...names].sort().join(','), curveIds: ids.filter((id) => !corners.has(id)), polygon: poly, area });
  }
  return loops;
}

/** A point just inside a counter-clockwise loop. */
export function insidePoint(loop: Loop): Vec {
  const poly = loop.polygon;
  // Step left from the middle of the longest edge, by a small fraction of its length.
  let best = 0;
  let bestLen = -1;
  for (let i = 0; i < poly.length; i++) {
    const l = dist(poly[i]!, poly[(i + 1) % poly.length]!);
    if (l > bestLen) {
      bestLen = l;
      best = i;
    }
  }
  const a = poly[best]!;
  const b = poly[(best + 1) % poly.length]!;
  const d = sub(b, a);
  const step = Math.min(bestLen * 0.01, Math.sqrt(loop.area) * 0.001);
  const n: Vec = [-d[1] / bestLen, d[0] / bestLen];
  return [(a[0] + b[0]) / 2 + n[0] * step, (a[1] + b[1]) / 2 + n[1] * step];
}

function boxAround(poly: readonly Vec[]): Box {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of poly) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY };
}

/** Does `outer` enclose `inner`? Loops don't cross, so one point decides. */
export function encloses(outer: Loop, inner: Loop): boolean {
  return outer !== inner && outer.area > inner.area && pointInPolygon(insidePoint(inner), outer.polygon);
}

export function findRegions(loops: readonly Loop[]): Region[] {
  const boxes = new Map(loops.map((l) => [l, { box: boxAround(l.polygon), p: insidePoint(l) }]));
  // As `encloses`, but most pairs are ruled out by their boxes: a pattern can have hundreds of shapes.
  const within = (outer: Loop, l: Loop) => {
    const b = boxes.get(outer)!.box;
    const p = boxes.get(l)!.p;
    return outer !== l && outer.area > l.area && inBox(p, b) && pointInPolygon(p, outer.polygon);
  };
  return loops.map((outer) => {
    const inside = loops.filter((l) => within(outer, l));
    // Direct children only: not inside another loop that is also inside `outer`.
    const holes = inside.filter((l) => !inside.some((m) => within(m, l)));
    return { key: outer.key, outer, holes };
  });
}

export function regionContains(r: Region, p: Vec): boolean {
  return pointInPolygon(p, r.outer.polygon) && !r.holes.some((h) => pointInPolygon(p, h.polygon));
}

/** The area under the cursor: the smallest one that contains the point. */
export function regionAt(regions: readonly Region[], p: Vec): Region | null {
  let best: Region | null = null;
  for (const r of regions) if (regionContains(r, p) && (!best || r.outer.area < best.outer.area)) best = r;
  return best;
}

/** Area of a region in mm²: the outline minus its holes. */
export function regionArea(r: Region): number {
  return r.outer.area - r.holes.reduce((s, h) => s + h.area, 0);
}

/** A loop and every loop inside it: a whole piece of artwork, letters and all. */
export function loopsWithin(loops: readonly Loop[], outline: Loop): Loop[] {
  return loops.filter((l) => l === outline || encloses(outline, l));
}

/** The loops made only of these curves, leaving out any inside another when `outer`. */
export function loopsOf(loops: readonly Loop[], curveIds: ReadonlySet<string>, outer = false): Loop[] {
  const whole = loops.filter((l) => l.curveIds.every((id) => curveIds.has(id)));
  return outer ? whole.filter((l) => !whole.some((o) => o !== l && encloses(o, l))) : whole;
}

/**
 * Double-click: the closed shape a curve belongs to, and everything inside it.
 * A curve that is not part of a closed shape brings its connected chain.
 */
export function shapeAndInside(doc: BilldDocument, loops: readonly Loop[], curveId: string): string[] {
  const own = loops.filter((l) => l.curveIds.includes(curveId));
  if (own.length === 0) return connectedChain(doc, curveId);
  // The biggest loop through this curve is the shape's outline.
  const outline = own.reduce((a, b) => (b.area > a.area ? b : a));
  const ids = new Set<string>(connectedChain(doc, curveId));
  for (const l of loops) if (l === outline || encloses(outline, l)) for (const id of l.curveIds) ids.add(id);
  // Loose curves fully inside count too.
  for (const c of visibleCurves(doc)) {
    if (ids.has(c.id) || !doc.sketch.curves[c.id]) continue;
    if (curvePolyline(c, 0.1).every((p) => pointInPolygon(p, outline.polygon))) ids.add(c.id);
  }
  return [...ids];
}

/**
 * Picks that stand for whole shapes: a curve added on its own brings the closed
 * shape it is on, and one taken away takes that shape with it. A curve two
 * shapes share is left as it is.
 */
export function wholeShapes(loops: readonly Loop[], before: ReadonlySet<string>, next: ReadonlySet<string>): Set<string> {
  const out = new Set(next);
  const on = (id: string) => {
    const mine = loops.filter((l) => l.curveIds.includes(id));
    return mine.length === 1 ? mine[0]!.curveIds : [];
  };
  for (const id of before) if (!next.has(id)) for (const c of on(id)) out.delete(c);
  for (const id of next) if (!before.has(id)) for (const c of on(id)) out.add(c);
  return out;
}

/**
 * The chain a curve is part of: curves joined end to end, following each
 * shared point only where exactly two curves meet. Where more meet (a square
 * touching another, a line branching off) the chain stops, so clicking one of
 * two connected squares picks just that square.
 */
export function connectedChain(doc: BilldDocument, curveId: string): string[] {
  return chainFinder(doc)(curveId);
}

/** connectedChain for asking about many curves of one drawing: the drawing is only gone through once. */
export function chainFinder(doc: BilldDocument): (curveId: string) => string[] {
  const byPoint = new Map<string, string[]>();
  const layers = new Set(doc.layers.filter((l) => l.visible).map((l) => l.id));
  const shown = new Set(Object.values(doc.sketch.curves).filter((c) => layers.has(c.layerId)).map((c) => c.id));
  for (const c of Object.values(doc.sketch.curves)) {
    if (!shown.has(c.id)) continue;
    const pts = curveEnds(c) ?? [];
    for (const p of new Set(pts)) byPoint.set(p, [...(byPoint.get(p) ?? []), c.id]);
  }
  return (curveId) => {
    const seen = new Set([curveId]);
    const start = doc.sketch.curves[curveId];
    for (const from of start ? curveEnds(start) ?? [] : []) {
      let p = from;
      for (;;) {
        const here = byPoint.get(p) ?? [];
        if (here.length !== 2) break;
        const next = here.find((id) => !seen.has(id));
        if (!next) break;
        seen.add(next);
        const ends = curveEnds(doc.sketch.curves[next]!) ?? [];
        const other = ends.find((q) => q !== p);
        if (!other) break;
        p = other;
      }
    }
    return [...seen];
  };
}

