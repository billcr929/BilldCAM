// Areas with crossing lines split: every closed space you can see between the
// drawn lines, whether or not the lines share points where they cross.
//
// The sketch itself is not changed. Each curve is cut, on paper only, where
// another one crosses or touches it, and the closed spaces between the pieces
// are the areas.
//
// Names. A build step remembers an area by its key, so a key must keep meaning
// the same place while the sketch is edited. A whole curve in an outline is
// named by its id, as in regions.ts. A piece is named by the crossings it runs
// between: `C5[C2+|C9-]` is the part of C5 from where C2 crosses it to its left,
// to where C9 crosses it to its right. `~` is a touch, nothing before or after
// the bar is C5's own end, and a number follows when the same two curves meet
// that way more than once. So a picked area
//   - follows its lines when they are moved or resized,
//   - stays what it was when more lines are drawn across it or a leftover is trimmed,
//   - is gone, and its step turns red, once lines that bound it no longer meet.

import { dist, distToSegment, inBox, type Vec } from './geometry';
import { closePairs, contacts, curvePart, curvePoint, curveSpan, JOIN, pointsBox, selfCrossing, type Contact } from './intersect';
import type { BilldDocument } from './model';
import { remember } from './memo';
import { findLoops, shapesDependOn, insidePoint, pointInPolygon, signedArea, type Loop, type Region } from './regions';
import { finishedSketch, type FinishedSketch } from './fillets';
import { curveEnds } from './model';
import { curvePolyline, resolveCurve, visibleCurves, type ResolvedCurve } from './sketchQuery';

const TOL = 0.005; // mm, outline accuracy, as in regions.ts
/** Pieces whose ends are this close (mm) join there. */
const NODE = 3 * JOIN;
/** Slivers smaller than this (mm²) are not areas; the 3D model ignores them too. */
const MIN_AREA = 1e-4;

/** A place on a curve where another one meets it. */
export interface Cut {
  readonly t: number;
  /** Name of the meeting, e.g. `C2+`. */
  readonly label: string;
}

/** Part of a curve between two cuts, or the whole curve. */
interface Piece {
  readonly name: string;
  readonly curve: ResolvedCurve;
}

const SIDE = { '1': '+', '-1': '-', '0': '~' } as const;

/** Named meetings of `c` with `other`, seen from `c`. */
function labelled(c: ResolvedCurve, other: ResolvedCurve, found: readonly Contact[], fromA: boolean): Cut[] {
  const seen = found.map((k) => ({ t: fromA ? k.ta : k.tb, s: fromA ? k.tb : k.ta, side: fromA ? k.side : -k.side }));
  // Count along whichever curve has a start; a circle's 3 o'clock is not a place that means anything.
  seen.sort((p, q) => (c.kind === 'circle' && other.kind !== 'circle' ? p.s - q.s : p.t - q.t));
  const count = new Map<number, number>();
  return seen.map(({ t, side }) => {
    const n = count.get(side) ?? 0;
    count.set(side, n + 1);
    return { t, label: `${other.id}${SIDE[String(side || 0) as keyof typeof SIDE]}${n || ''}` };
  });
}

function selfCuts(c: ResolvedCurve): Cut[] {
  const k = selfCrossing(c);
  return k ? [{ t: k.ta, label: `${c.id}${SIDE[String(k.side) as keyof typeof SIDE]}` }, { t: k.tb, label: `${c.id}${SIDE[String(-k.side || 0) as keyof typeof SIDE]}` }] : [];
}

/** Oldest curve first, so a line drawn later never renames a cut. */
const byAge = (a: string, b: string) => (Number(/\d+/.exec(a)?.[0] ?? 0) - Number(/\d+/.exec(b)?.[0] ?? 0)) || (a < b ? -1 : a > b ? 1 : 0);

/** Sort cuts along the curve, drop those at its ends, and make one of those in the same place. */
function tidyCuts(c: ResolvedCurve, cuts: readonly Cut[]): Cut[] {
  const near = 2 * JOIN;
  const inner = cuts.filter((k) => c.kind === 'circle' || (curveSpan(c, 0, k.t) > near && curveSpan(c, k.t, 1) > near)).sort((a, b) => a.t - b.t);
  const out: Cut[] = [];
  const merge = (into: Cut, k: Cut): Cut => (byAge(k.label, into.label) < 0 ? { t: into.t, label: k.label } : into);
  for (const k of inner) {
    const last = out[out.length - 1];
    if (last && curveSpan(c, last.t, k.t) <= near) out[out.length - 1] = merge(last, k);
    else out.push(k);
  }
  if (c.kind === 'circle' && out.length > 1 && curveSpan(c, out[out.length - 1]!.t, 1) + curveSpan(c, 0, out[0]!.t) <= near) {
    out[0] = merge(out[0]!, out.pop()!);
  }
  return out;
}

/** Where the other curves (and the curve itself) cut a curve, in order along it. */
export function cutsOn(c: ResolvedCurve, others: readonly ResolvedCurve[]): Cut[] {
  return tidyCuts(c, [...selfCuts(c), ...others.flatMap((o) => (o.id === c.id ? [] : labelled(c, o, contacts(c, o), true)))]);
}

function piecesOf(c: ResolvedCurve, cuts: readonly Cut[]): Piece[] {
  if (cuts.length === 0) return [{ name: c.id, curve: c }];
  const name = (a: string, b: string) => `${c.id}[${a}|${b}]`;
  if (c.kind === 'circle') {
    if (cuts.length === 1) return [{ name: c.id, curve: curvePart(c, cuts[0]!.t, cuts[0]!.t + 1) }];
    return cuts.map((k, i) => {
      const next = cuts[i + 1];
      return { name: name(k.label, (next ?? cuts[0]!).label), curve: curvePart(c, k.t, next ? next.t : cuts[0]!.t + 1) };
    });
  }
  const stops = [{ t: 0, label: '' }, ...cuts, { t: 1, label: '' }];
  return stops.slice(1).map((b, i) => ({ name: name(stops[i]!.label, b.label), curve: curvePart(c, stops[i]!.t, b.t) }));
}

// ---- Tracing closed spaces ----

interface Edge {
  /** Pieces lying on top of each other are one edge; any of them can name it. */
  readonly pieces: Piece[];
  readonly from: number;
  readonly to: number;
  readonly pts: readonly Vec[];
}

/** Gives points close together the same number. */
function nodeFinder(): (p: Vec) => number {
  const cells = new Map<string, { p: Vec; id: number }[]>();
  let next = 0;
  return (p) => {
    const [cx, cy] = [Math.floor(p[0] / NODE), Math.floor(p[1] / NODE)];
    let best: { p: Vec; id: number } | null = null;
    for (let x = cx - 1; x <= cx + 1; x++) {
      for (let y = cy - 1; y <= cy + 1; y++) {
        for (const n of cells.get(`${x},${y}`) ?? []) if (dist(n.p, p) <= NODE && (!best || dist(n.p, p) < dist(best.p, p))) best = n;
      }
    }
    if (best) return best.id;
    const n = { p, id: next++ };
    const key = `${cx},${cy}`;
    cells.set(key, [...(cells.get(key) ?? []), n]);
    return n.id;
  };
}

function sameTrack(a: ResolvedCurve, b: ResolvedCurve): boolean {
  const mid = (c: ResolvedCurve) => curvePoint(c, 0.5);
  const on = (c: ResolvedCurve, p: Vec) => {
    const pts = curvePolyline(c, JOIN / 2);
    return pts.some((q, i) => i > 0 && distToSegment(p, pts[i - 1]!, q) <= NODE);
  };
  return on(a, mid(b)) && on(b, mid(a));
}

function edgesOf(pieces: readonly Piece[]): Edge[] {
  const node = nodeFinder();
  const edges: Edge[] = [];
  const between = new Map<string, Edge[]>();
  for (const p of pieces) {
    const from = node(curvePoint(p.curve, 0));
    const to = node(curvePoint(p.curve, 1));
    if (from === to && curveSpan(p.curve, 0, 1) <= 2 * NODE) continue;
    const key = from < to ? `${from},${to}` : `${to},${from}`;
    const there = between.get(key) ?? [];
    const twin = there.find((e) => sameTrack(e.pieces[0]!.curve, p.curve));
    if (twin) {
      twin.pieces.push(p);
      continue;
    }
    const e: Edge = { pieces: [p], from, to, pts: curvePolyline(p.curve, TOL) };
    edges.push(e);
    between.set(key, [...there, e]);
  }
  return edges;
}

/** Direction in which a piece first gets `d` away from the end it leaves. */
function leaving(c: ResolvedCurve, fromStart: boolean, d: number): number {
  const at = (s: number) => curvePoint(c, fromStart ? s : 1 - s);
  const o = at(0);
  const n = 64;
  let lo = 0;
  let hi = 1;
  for (let i = 1; i <= n; i++) {
    if (dist(at(i / n), o) >= d) {
      hi = i / n;
      break;
    }
    lo = i / n;
  }
  for (let i = 0; i < 50; i++) {
    const m = (lo + hi) / 2;
    if (dist(at(m), o) < d) lo = m;
    else hi = m;
  }
  const p = at(hi);
  return Math.atan2(p[1] - o[1], p[0] - o[0]);
}

interface Face {
  /** Edge indexes in order round the outline. */
  readonly edges: readonly number[];
  /** For each edge, whether the outline runs along it backwards. */
  readonly back: readonly boolean[];
  readonly polygon: readonly Vec[];
  readonly area: number;
}

/** Closed spaces between the edges: outlines only, counter-clockwise, smallest possible. */
function faces(edges: readonly Edge[]): Face[] {
  // Half-edge 2i runs along edge i, 2i+1 back along it.
  const start = (h: number) => (h % 2 ? edges[h >> 1]!.to : edges[h >> 1]!.from);
  const end = (h: number) => start(h ^ 1);
  const reach = edges.map((e) => [e.pts[0]!, e.pts[e.pts.length - 1]!].map((o) => e.pts.reduce((m, p) => Math.max(m, dist(o, p)), 0)));

  const trace = (use: readonly boolean[]): number[][] => {
    const out = new Map<number, number[]>();
    edges.forEach((_, i) => {
      if (!use[i]) return;
      for (const h of [2 * i, 2 * i + 1]) out.set(start(h), [...(out.get(start(h)) ?? []), h]);
    });
    for (const list of out.values()) {
      if (list.length < 3) continue; // one or two edges are in order already
      // Compare all of them at the same distance out, so curves that leave the same way sort by how they bend.
      const d = 0.2 * Math.min(...list.map((h) => reach[h >> 1]![h % 2]!));
      const angle = new Map(list.map((h) => [h, leaving(edges[h >> 1]!.pieces[0]!.curve, h % 2 === 0, d)]));
      list.sort((a, b) => angle.get(a)! - angle.get(b)!);
    }
    const used = new Set<number>();
    const walks: number[][] = [];
    for (const list of out.values()) {
      for (const first of list) {
        if (used.has(first)) continue;
        const walk: number[] = [];
        let h = first;
        do {
          used.add(h);
          walk.push(h);
          // At the far end, take the edge just clockwise of the way back: the space stays on the left.
          const turn = out.get(end(h))!;
          h = turn[(turn.indexOf(h ^ 1) - 1 + turn.length) % turn.length]!;
        } while (h !== first);
        walks.push(walk);
      }
    }
    return walks;
  };

  // An edge with the same space on both sides (a dead end, or a line joining two shapes) bounds nothing.
  const walkOf = new Map<number, number>();
  trace(edges.map(() => true)).forEach((w, i) => w.forEach((h) => walkOf.set(h, i)));
  const walks = trace(edges.map((_, i) => walkOf.get(2 * i) !== walkOf.get(2 * i + 1)));

  const found: Face[] = [];
  for (const w of walks) {
    const polygon: Vec[] = [];
    for (const h of w) {
      const pts = edges[h >> 1]!.pts;
      polygon.push(...(h % 2 ? [...pts].reverse() : pts).slice(0, -1));
    }
    const area = signedArea(polygon);
    if (area >= MIN_AREA) found.push({ edges: w.map((h) => h >> 1), back: w.map((h) => h % 2 === 1), polygon, area });
  }
  return found;
}

// ---- Areas ----

const curveOfName = (name: string) => name.split('[')[0]!;

function loopOf({ sketch, corners }: FinishedSketch, names: readonly string[], polygon: readonly Vec[], area: number): Loop {
  const curveIds = [...new Set(names.map(curveOfName))].filter((id) => sketch.curves[id] && !corners.has(id));
  return { key: [...names].sort().join(','), curveIds, polygon, area };
}

/** The curves that make up each finished corner, in no particular order. */
function cornerCurves({ corners }: FinishedSketch): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [id, c] of corners) out.set(c.pointId, [...(out.get(c.pointId) ?? []), id]);
  return out;
}

/**
 * Names for the pieces round an outline, given the choices for each in order.
 * A finished corner goes by the two curves it joins, so rounding a corner, or
 * taking that off again, keeps the area. It is named itself only where a line
 * crosses it, or leaves from its end.
 */
function cornerNames(finished: FinishedSketch, options: readonly (readonly string[])[]): string[] {
  const { corners, usedUp } = finished;
  if (corners.size === 0) return options.map((o) => o[0]!);
  const n = options.length;
  const parts = cornerCurves(finished);
  const names: (string | null)[] = options.map((o) => o.find((x) => !corners.has(curveOfName(x))) ?? o[0]!);
  const extra = new Set<string>();
  options.forEach((o, i) => {
    for (const option of o) {
      const corner = corners.get(option);
      if (!corner || names[i] === null || !corners.has(curveOfName(names[i]!))) continue;
      const mine = parts.get(corner.pointId)!;
      const at = (k: number) => options[((k % n) + n) % n]!;
      const has = (k: number) => at(k).some((x) => mine.includes(x));
      // The whole corner must be here in one run, between the two curves it joins.
      let from = i;
      let to = i;
      while (to - from < n && has(from - 1)) from--;
      while (to - from < n && has(to + 1)) to++;
      if (to - from + 1 !== mine.length) continue;
      const joined = (k: number): string | undefined =>
        corner.joins.find((j) => at(k).some((x) => curveOfName(x) === j || (usedUp.has(j) && corners.get(x)?.joins.includes(j))));
      const [a, b] = [joined(from - 1), joined(to + 1)];
      if (!a || !b || (a === b && n > mine.length + 1)) continue;
      for (const j of corner.joins) if (usedUp.has(j)) extra.add(j);
      for (let k = from; k <= to; k++) names[((k % n) + n) % n] = null;
    }
  });
  return [...names.filter((x) => x !== null), ...extra];
}

/** Every closed space's outline, split where lines cross, in groups of lines that meet. */
function loopGroups(doc: BilldDocument, all: boolean): Loop[][] {
  const finished = finishedSketch(doc);
  const { sketch } = finished;
  const curves = all ? Object.values(sketch.curves).map((c) => resolveCurve(sketch, c)) : visibleCurves(doc);
  const cuts: Cut[][] = curves.map(selfCuts);
  for (const [i, j] of closePairs(curves)) {
    const found = contacts(curves[i]!, curves[j]!);
    if (found.length === 0) continue;
    cuts[i]!.push(...labelled(curves[i]!, curves[j]!, found, true));
    cuts[j]!.push(...labelled(curves[j]!, curves[i]!, found, false));
  }
  const edges = edgesOf(curves.flatMap((c, i) => piecesOf(c, tidyCuts(c, cuts[i]!))));

  // Where lines lie on top of each other, prefer the name of a shape as it was drawn.
  const drawn = new Map<string, Loop[]>();
  if (edges.some((e) => e.pieces.length > 1)) for (const l of findLoops(doc, all)) for (const id of l.curveIds) drawn.set(id, [...(drawn.get(id) ?? []), l]);
  const toLoop = (f: Face): Loop => {
    const options = f.edges.map((i) => edges[i]!.pieces.map((p) => p.name));
    if (options.some((o) => o.length > 1)) {
      const sides = options.filter((o) => !o.every((n) => finished.corners.has(curveOfName(n))));
      const own = sides[0]
        ?.flatMap((n) => drawn.get(n) ?? [])
        .find((l) => l.curveIds.length === sides.length && sides.every((o) => o.some((n) => l.curveIds.includes(n))));
      if (own) return { ...own, polygon: f.polygon, area: f.area };
    }
    return loopOf(finished, cornerNames(finished, options), f.polygon, f.area);
  };

  // Follow the edges from node to node to tell which spaces belong together.
  const above = new Map<number, number>();
  const root = (n: number): number => {
    let r = n;
    while (above.has(r)) r = above.get(r)!;
    if (r !== n) above.set(n, r);
    return r;
  };
  const found = faces(edges);
  // Only through edges that bound something: a line joining two shapes doesn't make them one.
  for (const f of found) for (const i of f.edges) if (root(edges[i]!.from) !== root(edges[i]!.to)) above.set(root(edges[i]!.from), root(edges[i]!.to));
  const groups = new Map<number, Loop[]>();
  for (const f of found) {
    const g = root(edges[f.edges[0]!]!.from);
    groups.set(g, [...(groups.get(g) ?? []), toLoop(f)]);
  }
  return [...groups.values()];
}

/** Every closed space's outline, split where lines cross. `all` includes hidden layers. */
export function splitLoops(doc: BilldDocument, all = false): Loop[] {
  return loopGroups(doc, all).flat();
}

/** Every area you can click: the closed spaces between lines, split where lines cross, minus the shapes inside them. */
export function findAreas(doc: BilldDocument, all = false): Region[] {
  return Object.isFrozen(doc.sketch) ? [...knownAreas(doc, all)] : areasIn(doc, all);
}

const knownAreas = remember(4, shapesDependOn, areasIn);

function areasIn(doc: BilldDocument, all: boolean): Region[] {
  const groups = loopGroups(doc, all);
  const boxes = new Map(groups.flat().map((l) => [l, pointsBox(l.polygon)]));
  const holes = new Map<Loop, Loop[]>();
  for (const group of groups) {
    // Spaces in one group lie side by side; only a whole group can sit inside a space of another.
    const p = insidePoint(group.reduce((a, b) => (b.area > a.area ? b : a)));
    let parent: Loop | null = null;
    for (const other of groups) {
      if (other === group) continue;
      for (const l of other) if ((!parent || l.area < parent.area) && inBox(p, boxes.get(l)!) && pointInPolygon(p, l.polygon)) parent = l;
    }
    if (parent) holes.set(parent, [...(holes.get(parent) ?? []), ...group]);
  }
  return groups.flat().map((outer) => ({ key: outer.key, outer, holes: holes.get(outer) ?? [] }));
}

type CutsBetween = (c: ResolvedCurve, other: ResolvedCurve) => readonly Cut[];

interface Outline {
  readonly loop: Loop;
  /** The pieces in order, counter-clockwise round the area. `back` pieces run against that. */
  readonly parts: readonly { readonly curve: ResolvedCurve; readonly back: boolean }[];
}

/** The outline a key names, worked out from just the curves in the key, or undefined when it is no longer there. */
function outlineOf(doc: BilldDocument, key: string, cutsBetween: CutsBetween): Outline | undefined {
  const finished = finishedSketch(doc);
  const { sketch, corners, usedUp } = finished;
  const get = (id: string) => {
    const c = sketch.curves[id];
    return c && resolveCurve(sketch, c);
  };
  const names = key.split(',');
  if (names.some((n) => !sketch.curves[curveOfName(n)] && !usedUp.has(n))) return undefined;
  /** Points of the sketch as drawn that the named curves run up to. */
  const reached = new Map<string, Set<string>>();
  const reaches = (id: string, start: boolean, end: boolean) => {
    const ends = corners.size && !corners.has(id) ? curveEnds(doc.sketch.curves[id]!) : null;
    if (ends && start) reached.set(ends[0], (reached.get(ends[0]) ?? new Set()).add(id));
    if (ends && end) reached.set(ends[1], (reached.get(ends[1]) ?? new Set()).add(id));
  };
  const pieces: Piece[] = [];
  for (const name of names) {
    if (usedUp.has(name)) {
      reaches(name, true, true);
      continue;
    }
    const m = /^([^[|\]]+)(?:\[([^|\]]*)\|([^|\]]*)\])?$/.exec(name);
    const c = m && get(m[1]!);
    if (!c) return undefined;
    if (m[2] === undefined || m[3] === undefined) {
      // A whole circle in an outline with other lines joins them at the one place it touches them.
      const touches = c.kind === 'circle' ? tidyCuts(c, names.flatMap((n) => (n === name || usedUp.has(n) ? [] : cutsBetween(c, get(curveOfName(n))!)))) : [];
      if (touches.length > 1) return undefined;
      pieces.push(...piecesOf(c, touches));
      reaches(c.id, true, true);
      continue;
    }
    const where = (label: string, atEnd: number): number | undefined => {
      if (label === '') return c.kind === 'circle' ? undefined : atEnd;
      const other = get(/^(.*)[+\-~]\d*$/.exec(label)?.[1] ?? '');
      if (!other) return undefined;
      return cutsBetween(c, other).find((k) => k.label === label)?.t;
    };
    const t0 = where(m[2], 0);
    let t1 = where(m[3], 1);
    if (t0 === undefined || t1 === undefined) return undefined;
    if (c.kind === 'circle' && t1 <= t0) t1 += 1;
    if (t1 <= t0) return undefined;
    pieces.push({ name, curve: curvePart(c, t0, t1) });
    reaches(c.id, m[2] === '', m[3] === '');
  }
  // A finished corner between two of the curves goes unnamed.
  const named = new Set(names.map((n) => corners.get(curveOfName(n))?.pointId));
  for (const [pointId, ids] of reached.size ? cornerCurves(finished) : []) {
    if (named.has(pointId) || !corners.get(ids[0]!)!.joins.every((j) => reached.get(pointId)?.has(j))) continue;
    for (const id of ids) pieces.push({ name: id, curve: get(id)! });
  }
  // It must still be one closed outline that uses every piece.
  const edges = edgesOf(pieces);
  if (edges.length !== pieces.length) return undefined;
  const whole = faces(edges).find((f) => f.edges.length === edges.length);
  return (
    whole && {
      loop: loopOf(finished, names, whole.polygon, whole.area),
      parts: whole.edges.map((e, i) => ({ curve: edges[e]!.pieces[0]!.curve, back: whole.back[i]! })),
    }
  );
}

/** Is this area bounded by pieces of curves, rather than by whole ones? */
export const isSplit = (key: string): boolean => key.includes('[');

/** The pieces round an area, in order, or undefined when it is no longer there. */
export function areaParts(doc: BilldDocument, key: string): Outline['parts'] | undefined {
  return outlineOf(doc, key, (c, other) => (other.id === c.id ? selfCuts(c) : labelled(c, other, contacts(c, other), true)))?.parts;
}

/**
 * Finds the shape at a click: a shape as drawn when the click is within `tol` of
 * its outline, else the smallest area around the point, split where lines cross.
 */
export function shapePicker(doc: BilldDocument): (p: Vec, tol: number) => Loop | undefined {
  const drawn = findLoops(doc, true);
  const split = splitLoops(doc, true);
  const smallest = (ls: Loop[]) => ls.sort((a, b) => a.area - b.area)[0];
  return (p, tol) =>
    smallest(drawn.filter((l) => l.polygon.some((a, i) => distToSegment(p, a, l.polygon[(i + 1) % l.polygon.length]!) <= tol))) ??
    smallest(split.filter((l) => pointInPolygon(p, l.polygon)));
}

/** Finds outlines by key, for building. */
export interface LoopTable {
  get(key: string): Loop | undefined;
}

/** Outlines by key, on every layer: shapes as drawn, and areas split where lines cross. */
export function loopTable(doc: BilldDocument): LoopTable {
  return Object.isFrozen(doc.sketch) ? knownTable(doc) : tableOf(doc);
}

const knownTable = remember(6, (doc: BilldDocument) => shapesDependOn(doc, true), tableOf);

function tableOf(doc: BilldDocument): LoopTable {
  const known = new Map<string, Loop | undefined>(findLoops(doc, true).map((l) => [l.key, l]));
  // Neighbouring areas share crossings; work each out once.
  const cuts = new Map<string, readonly Cut[]>();
  const cutsBetween: CutsBetween = (c, other) => {
    const pair = `${c.id} ${other.id}`;
    const found = cuts.get(pair) ?? (other.id === c.id ? selfCuts(c) : labelled(c, other, contacts(c, other), true));
    cuts.set(pair, found);
    return found;
  };
  return {
    get(key) {
      if (!known.has(key)) known.set(key, outlineOf(doc, key, cutsBetween)?.loop);
      return known.get(key);
    },
  };
}
