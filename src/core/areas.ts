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
import { findLoops, insidePoint, pointInPolygon, signedArea, type Loop, type Region } from './regions';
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

function loopOf(names: readonly string[], polygon: readonly Vec[], area: number): Loop {
  return { key: [...names].sort().join(','), curveIds: [...new Set(names.map(curveOfName))], polygon, area };
}

/** Every closed space's outline, split where lines cross, in groups of lines that meet. */
function loopGroups(doc: BilldDocument, all: boolean): Loop[][] {
  const curves = all ? Object.values(doc.sketch.curves).map((c) => resolveCurve(doc.sketch, c)) : visibleCurves(doc);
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
      const own = options[0]!
        .flatMap((n) => drawn.get(n) ?? [])
        .find((l) => l.curveIds.length === options.length && options.every((o) => o.some((n) => l.curveIds.includes(n))));
      if (own) return { ...own, polygon: f.polygon, area: f.area };
    }
    return loopOf(options.map((o) => o[0]!), f.polygon, f.area);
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
  const get = (id: string) => {
    const c = doc.sketch.curves[id];
    return c && resolveCurve(doc.sketch, c);
  };
  const names = key.split(',');
  if (names.some((n) => !doc.sketch.curves[curveOfName(n)])) return undefined;
  const pieces: Piece[] = [];
  for (const name of names) {
    const m = /^([^[|\]]+)(?:\[([^|\]]*)\|([^|\]]*)\])?$/.exec(name);
    const c = m && get(m[1]!);
    if (!c) return undefined;
    if (m[2] === undefined || m[3] === undefined) {
      // A whole circle in an outline with other lines joins them at the one place it touches them.
      const touches = c.kind === 'circle' ? tidyCuts(c, names.flatMap((n) => (n === name ? [] : cutsBetween(c, get(curveOfName(n))!)))) : [];
      if (touches.length > 1) return undefined;
      pieces.push(...piecesOf(c, touches));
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
  }
  // It must still be one closed outline that uses every piece.
  const edges = edgesOf(pieces);
  if (edges.length !== names.length) return undefined;
  const whole = faces(edges).find((f) => f.edges.length === edges.length);
  return (
    whole && {
      loop: loopOf(names, whole.polygon, whole.area),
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
