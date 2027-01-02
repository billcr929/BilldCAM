// Profile cuts: the tool runs along the outside or inside of an outline, in
// passes down to the bottom. Through-cuts can leave tabs: short bridges at the
// bottom that hold the part until the end. Passes ramp down along the outline
// (see ramp.ts), so the bit spirals down instead of plunging.

import { areaPaths, type Path64, type Paths64 } from 'clipper2-ts';
import { MIN_AREA, SCALE, areaMm2, offset, pieces, simplifyLoops } from './clip';
import { distToSegment } from '../core/geometry';
import { APPROACH, passDepths, type MoveList, type Pt } from './moves';
import { insideArea, type CutParams } from './pocket';
import { LoopPath, firstPast, rampLength } from './ramp';
import { ANCHOR, joinSpans, stripDistance, tabStrip, type TabStrip } from './tabs';

export interface Tabs {
  readonly count: number;
  /** Length of material each tab leaves, mm. */
  readonly width: number;
  readonly height: number;
  /** Picked spots, mm: a tab on the nearest spot of the loop each is beside, instead of `count` evenly spaced. */
  readonly at?: readonly Pt[];
  /**
   * Bill (1-2): the bit climbs onto the tab and down off it on a slope, straight
   * (angled) or rounded (domed), instead of stopping to lift. The tab keeps its
   * width at full height; the slopes stand on either side of it.
   */
  readonly shape?: 'angled' | 'domed';
}

/** How far along the cut a tab's slope runs, for each mm it climbs. */
export const TAB_SLOPE_RUN = 2;
/** Length of each sloped side of a tab, mm. */
export const tabRun = (tabs: Pick<Tabs, 'shape' | 'height'>): number => (tabs.shape ? TAB_SLOPE_RUN * tabs.height : 0);
/** Pieces each rounded side is cut in. */
const DOME_STEPS = 8;

/** A picked tab spot counts for a loop this close to it, mm (more for wide bits). */
export const PICK_REACH = 10;

/** How far a point is from the outlines of an area, mm. */
export const distanceTo = (area: Paths64, q: Pt): number =>
  Math.min(...area.flatMap((path) => toPts(path).map((a, i, all) => distToSegment(q, a, all[(i + 1) % all.length]!))));

const toPts = (p: Path64): Pt[] => p.map((q) => [q.x / SCALE, q.y / SCALE] as const);

/** The tool-centre loops of a profile, oriented for the cut direction. */
export function profileLoops(region: Paths64, side: 'outside' | 'inside', p: CutParams): Pt[][] | string {
  const shifted = offset(region, side === 'outside' ? p.r : -p.r);
  if (areaMm2(shifted) < MIN_AREA) return 'The bit is too big to fit';
  const loops: Pt[][] = [];
  for (const piece of pieces(shifted)) {
    simplifyLoops(piece).forEach((path, i) => {
      // Outside: only the outer edge. The part is on the loop's inside.
      if (side === 'outside' && i > 0) return;
      // Material sits inside the loop for an outside cut or around an island, outside it otherwise.
      const materialInside = side === 'outside' || i > 0;
      const ccw = areaPaths([path]) > 0;
      // Climb keeps the material on the right; counter-clockwise has the inside on the left.
      const wantCcw = materialInside ? !p.climb : p.climb;
      const pts = toPts(path);
      loops.push(ccw === wantCcw ? pts : pts.reverse());
    });
  }
  return loops;
}

/**
 * Where the tabs of one toolpath stand, set by its first (roughing) loops and
 * shared with its finish passes, so a finish pass never cuts through a tab
 * the roughing left.
 */
export interface TabPlan {
  /** Tab centres and loop start points, in the order they were placed. */
  centres: Pt[];
  starts: Pt[];
  /** Length of each tab span along the loop, tool included, mm. */
  span: number;
  /** The wood each tab needs, in the same order as the centres. */
  strips: TabStrip[];
}

const near = (pts: readonly Pt[], c: Pt): number => {
  let best = 0;
  let bd = Infinity;
  pts.forEach((q, i) => {
    const d = (q[0] - c[0]) ** 2 + (q[1] - c[1]) ** 2;
    if (d < bd) {
      bd = d;
      best = i;
    }
  });
  return best;
};

/** Distance along a closed polyline to the point nearest c, and how far c is from it. */
function project(closed: readonly Pt[], cum: readonly number[], c: Pt): { s: number; d: number } {
  let best = { s: 0, d: Infinity };
  for (let i = 1; i < closed.length; i++) {
    const [ax, ay] = closed[i - 1]!;
    const [bx, by] = closed[i]!;
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((c[0] - ax) * dx + (c[1] - ay) * dy) / l2)) : 0;
    const d = Math.hypot(ax + dx * t - c[0], ay + dy * t - c[1]);
    if (d < best.d) best = { s: cum[i - 1]! + t * Math.sqrt(l2), d };
  }
  return best;
}

type LoopGeo = { closed: Pt[]; cum: number[]; L: number };

function pointAt(g: LoopGeo, s: number): { p: Pt; dir: Pt } {
  const i = firstPast(g.cum, s);
  const a = g.closed[i - 1]!;
  const b = g.closed[i]!;
  const l = Math.max(1e-12, g.cum[i]! - g.cum[i - 1]!);
  const t = Math.max(0, Math.min(1, (s - g.cum[i - 1]!) / l));
  return { p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], dir: [(b[0] - a[0]) / l, (b[1] - a[1]) / l] };
}

/**
 * A tab holds only if the rest of the loop stays clear of its wood. Near an
 * inside corner the pass along the other side cuts it away, and in a narrow
 * slot nothing is left for it to reach, so such tabs slide along the loop until
 * they hold. Failing that, all of them are spread over the places that hold.
 * Null if they can't be placed.
 */
function keepOffCorners(g: LoopGeo, spans: [number, number][], region: Paths64, side: 'outside' | 'inside', r: number, width: number): [number, number][] | null {
  const ms = wallSide(g, region, side, r);
  // Inside corners: where the path turns sharply away from the material.
  const corners: number[] = [];
  for (let i = 1; i < g.closed.length; i++) {
    const a = g.closed[i - 1]!;
    const b = g.closed[i]!;
    const c = g.closed[i + 1 < g.closed.length ? i + 1 : 1]!;
    const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const l2 = Math.hypot(c[0] - b[0], c[1] - b[1]);
    if (l1 < 1e-9 || l2 < 1e-9) continue;
    const n1: Pt = [(-(b[1] - a[1]) / l1) * ms, ((b[0] - a[0]) / l1) * ms];
    const turn = ((c[0] - b[0]) * n1[0] + (c[1] - b[1]) * n1[1]) / l2;
    if (turn < -0.17) corners.push(g.cum[i]!);
  }
  const circ = (x: number, y: number) => Math.min(Math.abs(x - y), g.L - Math.abs(x - y));
  // The part this loop goes round. One next to it may well hold a tab.
  const { p: start, dir: ahead } = pointAt(g, g.L / 2);
  const own = pieces(region).filter((p) => insideArea(p, start[0] - ahead[1] * ms * (r + 0.3), start[1] + ahead[0] * ms * (r + 0.3)));
  const n = Math.max(8, Math.ceil(g.L / 0.2));
  const step = g.L / n;
  const path = everyStep(g, n, step);
  const holds = (from: number, to: number, scrap: boolean): boolean => {
    for (const k of corners) if ((k >= from - r && k <= to + r) || circ(k, from) < r || circ(k, to) < r) return false;
    const { p: c, dir } = pointAt(g, (from + to) / 2);
    const spot = (along: number, out: number): Pt => [c[0] + dir[0] * along + dir[1] * ms * out, c[1] + dir[1] * along - dir[0] * ms * out];
    // The tab's wood just past the wall, and the scrap it reaches on the other side of the cut.
    const wood = [spot(0, -r - 0.3)];
    if (scrap) {
      const beyond = [-width / 2, 0, width / 2].flatMap((along) => [spot(along, r + 0.3), spot(along, r + ANCHOR)]);
      // Across a slot barely wider than the bit is the same part again, not scrap.
      if (beyond.some(([x, y]) => (side === 'inside' ? !insideArea(region, x, y) : own.some((p) => insideArea(p, x, y))))) return false;
      wood.push(...beyond);
    }
    return !path.some((q, i) => {
      const t = i * step;
      if (t > from - 0.05 && t < to + 0.05) return false;
      return wood.some((w) => Math.hypot(q[0] - w[0], q[1] - w[1]) < r - 0.05);
    });
  };
  const room = spans.length > 0 ? (0.8 * g.L) / (2 * spans.length) : 0;
  const slide = (scrap: boolean): [number, number][] | null => {
    const out: [number, number][] = [];
    for (const [a, b] of spans) {
      const w = b - a;
      let placed: [number, number] | null = null;
      for (let k = 0; k <= room && !placed; k += 0.5) {
        for (const d of k === 0 ? [0] : [k, -k]) {
          const from = a + d;
          if (from < w / 2 || from + w > g.L - w / 2) continue;
          if (holds(from, from + w, scrap)) {
            placed = [from, from + w];
            break;
          }
        }
      }
      if (!placed) return null;
      out.push(placed);
    }
    return out;
  };
  const spread = (): [number, number][] | null => {
    const w = spans[0]![1] - spans[0]![0];
    const good: number[] = [];
    for (let from = w / 2; from + w <= g.L - w / 2; from += 0.5) if (holds(from, from + w, true)) good.push(from);
    if (good.length < spans.length) return null;
    const out = spans.map((_, i): [number, number] => {
      const from = good[Math.floor(((i + 0.5) * good.length) / spans.length)]!;
      return [from, from + w];
    });
    return out.every(([a], i) => i === 0 || a - out[i - 1]![0] >= 1.5 * w) ? out : null;
  };
  if (spans.length === 0) return [];
  // In a hole too narrow to leave any scrap, nothing is there to hold and any place will do.
  return slide(true) ?? spread() ?? (side === 'inside' ? slide(false) : null);
}

/** Which side of a loop its wall is on: 1 for the left of the way it runs, -1 for the right. */
function wallSide(g: LoopGeo, region: Paths64, side: 'outside' | 'inside', r: number): 1 | -1 {
  // The same side all along a loop, so most of a few places decides.
  let vote = 0;
  for (let i = 0; i < 16; i++) {
    const { p: q, dir } = pointAt(g, ((i + 0.5) * g.L) / 16);
    vote += insideArea(region, q[0] - dir[1] * (r + 0.3), q[1] + dir[0] * (r + 0.3)) === (side === 'outside') ? 1 : -1;
  }
  return vote >= 0 ? 1 : -1;
}

/** Where a loop has to lift over other cuts' tabs: spans along it. Spans past its end wrap round. */
function overTabs(g: LoopGeo, strips: readonly TabStrip[], r: number): [number, number][] {
  const xs = g.closed.map((q) => q[0]);
  const ys = g.closed.map((q) => q[1]);
  const box = [xs.reduce((a, b) => Math.min(a, b)), ys.reduce((a, b) => Math.min(a, b)), xs.reduce((a, b) => Math.max(a, b)), ys.reduce((a, b) => Math.max(a, b))] as const;
  const out: [number, number][] = [];
  const n = Math.max(8, Math.ceil(g.L / 0.2));
  const step = g.L / n;
  let pts: Pt[] | null = null;
  for (const s of strips) {
    const far = s.half + s.back + s.reach + r;
    if (s.c[0] < box[0] - far || s.c[1] < box[1] - far || s.c[0] > box[2] + far || s.c[1] > box[3] + far) continue;
    pts ??= everyStep(g, n, step);
    const hit = pts.map((q) => stripDistance(s, q[0], q[1]) < r + 0.01);
    for (let i = 0; i < n; i++) {
      if (!hit[i] || hit[(i + n - 1) % n]) continue;
      let k = 1;
      while (hit[(i + k) % n] && k < n) k++;
      // From one step before the first touch to one after the last.
      out.push([(i - 1) * step, (i + k) * step]);
    }
    if (hit.every(Boolean)) out.push([0, g.L]);
  }
  return out;
}

/** `n` places along a loop, `step` apart. */
function everyStep(g: LoopGeo, n: number, step: number): Pt[] {
  let i = 1;
  return Array.from({ length: n }, (_, k) => {
    while (i < g.cum.length - 1 && g.cum[i]! < k * step) i++;
    const a = g.closed[i - 1]!;
    const b = g.closed[i]!;
    const t = Math.min(1, (k * step - g.cum[i - 1]!) / Math.max(1e-12, g.cum[i]! - g.cum[i - 1]!));
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  });
}

/** Start a loop somewhere else, `s0` along it, and move its spans to match. */
function startAt(g: LoopGeo, spans: readonly (readonly [number, number])[], s0: number): { geo: LoopGeo; spans: [number, number][] } {
  const { p } = pointAt(g, s0);
  const rest = g.closed.slice(0, -1).map((q, i) => ({ q, s: g.cum[i]! }));
  const pts = [p, ...rest.filter((x) => x.s > s0 + 1e-6).map((x) => x.q), ...rest.filter((x) => x.s < s0 - 1e-6).map((x) => x.q)];
  return { geo: measure(pts), spans: spans.map(([a, b]) => (a >= s0 ? [a - s0, b - s0] : [a - s0 + g.L, b - s0 + g.L])) };
}

function measure(pts: readonly Pt[]): LoopGeo {
  const closed = [...pts, pts[0]!];
  const cum = [0];
  for (let i = 1; i < closed.length; i++) cum.push(cum[i - 1]! + Math.hypot(closed[i]![0] - closed[i - 1]![0], closed[i]![1] - closed[i - 1]![1]));
  return { closed, cum, L: cum[cum.length - 1]! };
}

/** Arc-length spans [from, to] along a loop of length L where tabs stand. */
export function tabSpans(L: number, tabs: Tabs, r: number): [number, number][] {
  const span = tabs.width + 2 * r + 2 * tabRun(tabs);
  // Keep at least one tab span of cut between tabs, and the start point clear.
  const n = Math.min(tabs.count, Math.floor(L / (2 * span)));
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const c = ((i + 0.5) * L) / n;
    out.push([c - span / 2, c + span / 2]);
  }
  return out;
}

/** Cut a profile of `region` from `top` down to `bottom`. Returns why it can't, or null. */
export function profile(
  region: Paths64,
  top: number,
  bottom: number,
  side: 'outside' | 'inside',
  p: CutParams,
  tabs: Tabs | null,
  out: MoveList,
  shared: TabPlan = { centres: [], starts: [], span: 0, strips: [] },
  /** Tabs of the other toolpaths, to lift over. */
  others: readonly TabStrip[] = [],
): string | null {
  const raw = profileLoops(region, side, p);
  if (typeof raw === 'string') return raw;
  const tabTop = bottom + (tabs?.height ?? 0);
  const wantTabs = tabs !== null && tabs.count > 0;
  // Finish passes start where the roughing started, so their tabs line up.
  const loops = shared.starts.length > 0 ? raw.map((pts) => {
    let i = 0;
    let bd = Infinity;
    for (const st of shared.starts) {
      const j = near(pts, st);
      const d = Math.hypot(pts[j]![0] - st[0], pts[j]![1] - st[1]);
      if (d < bd) {
        bd = d;
        i = j;
      }
    }
    return [...pts.slice(i), ...pts.slice(0, i)];
  }) : raw;
  const geo = loops.map(measure);
  const spansFor: [number, number][][] = geo.map(() => []);
  /** Tabs of the other loops here, by loop. */
  const besides: TabStrip[][] = geo.map(() => []);
  if (wantTabs && shared.centres.length > 0) {
    // Each tab goes on the loop round its own wall, at the matching place.
    const walls = geo.map((g) => (geo.length > 1 ? wallSide(g, region, side, p.r) : 1));
    shared.centres.forEach((c, k) => {
      let bi = -1;
      let bp = { s: 0, d: Infinity };
      let facing = false;
      geo.forEach((g, i) => {
        const pr = project(g.closed, g.cum, c);
        const { dir } = pointAt(g, pr.s);
        const { out: away } = shared.strips[k]!;
        // A neighbour's loop can be as near, but its wall is the other way.
        const own = (-dir[1] * away[0] + dir[0] * away[1]) * walls[i]! <= 0;
        if (own === facing ? pr.d < bp.d : own) {
          bp = pr;
          bi = i;
          facing = own;
        }
      });
      if (bi < 0) return;
      besides.forEach((b, i) => i !== bi && b.push(shared.strips[k]!));
      const L = geo[bi]!.L;
      const h = Math.min(shared.span, L) / 2;
      const from = Math.max(0, Math.min(L - 2 * h, bp.s - h));
      spansFor[bi]!.push([from, from + 2 * h]);
    });
    for (const sp of spansFor) {
      sp.sort((a, b) => a[0] - b[0]);
      // Overlapping tabs become one.
      for (let i = 1; i < sp.length; i++) {
        if (sp[i]![0] <= sp[i - 1]![1]) {
          sp[i - 1]![1] = Math.max(sp[i - 1]![1], sp[i]![1]);
          sp.splice(i--, 1);
        }
      }
    }
  } else if (wantTabs) {
    const span = tabs.width + 2 * p.r + 2 * tabRun(tabs);
    for (let li = 0; li < geo.length; li++) {
      const g = geo[li]!;
      // Picked spots belong to the loop they are nearest, when it's near enough.
      const mine = tabs.at?.filter((q) => {
        const d = geo.map((o) => project(o.closed, o.cum, q).d);
        return d[li]! <= Math.min(...d) + 1e-9 && d[li]! <= PICK_REACH + 2 * p.r;
      });
      const want = mine ? mine.length : tabs.count;
      if (want === 0) continue;
      if (mine) {
        // Start the loop in the middle of the widest gap between the spots, so no tab straddles the start.
        const ss = mine.map((q) => project(g.closed, g.cum, q).s).sort((a, b) => a - b);
        let best = 0;
        let gap = -1;
        ss.forEach((x, i) => {
          const d = i + 1 < ss.length ? ss[i + 1]! - x : ss[0]! + g.L - x;
          if (d > gap) [gap, best] = [d, i];
        });
        const pts = g.closed.slice(0, -1);
        const j = near(pts, pointAt(g, (ss[best]! + gap / 2) % g.L).p);
        geo[li] = measure([...pts.slice(j), ...pts.slice(0, j)]);
      }
      const gl = geo[li]!;
      const h = Math.min(span, gl.L) / 2;
      const spans: [number, number][] = mine
        ? mine.map((q) => project(gl.closed, gl.cum, q).s).sort((a, b) => a - b).map((s) => {
            const from = Math.max(0, Math.min(gl.L - 2 * h, s - h));
            return [from, from + 2 * h] as [number, number];
          })
        : tabSpans(gl.L, tabs, p.r);
      // Two picked spots too close together make one tab.
      for (let i = 1; i < spans.length; i++) if (spans[i]![0] <= spans[i - 1]![1]) (spans[i - 1]![1] = Math.max(spans[i - 1]![1], spans[i]![1])), spans.splice(i--, 1);
      const sp = keepOffCorners(gl, spans, region, side, p.r, tabs.width + 2 * tabRun(tabs));
      if (sp === null) return mine ? 'A tab would land where the bit cuts it away. Pick another spot.' : 'A tab would land where the bit cuts it away. Use fewer tabs.';
      if (sp.length < (mine ? spans.length : want)) return sp.length === 0 ? 'No tabs fit on this shape. Turn tabs off.' : `Only ${sp.length} of ${want} tabs fit on this shape`;
      spansFor[li] = sp;
    }
    shared.span = span;
    geo.forEach((g, li) => {
      const ms = wallSide(g, region, side, p.r);
      for (const [a, b] of spansFor[li]!) {
        const { p: c, dir } = pointAt(g, (a + b) / 2);
        const strip = tabStrip(c, dir, [dir[1] * ms, -dir[0] * ms], tabs.width + 2 * tabRun(tabs), p.r, tabTop, side === 'inside' ? region : null);
        shared.centres.push(c);
        shared.strips.push(strip);
        besides.forEach((x, i) => i !== li && x.push(strip));
      }
    });
  }
  // Lift over the tabs of the cuts beside this one, so they keep the wood they stand in.
  /** Loops that lift over others' tabs too: their own tabs stay square (wider, so still holding). */
  const square = geo.map(() => false);
  const liftFor = geo.map((g, li) => {
    const [x, y] = g.closed[0]!;
    const near = [...besides[li]!, ...others].filter((s) => {
      if (s.top <= bottom + 1e-9) return false;
      // Cuts inside a hole and cuts outside it have the wall between them.
      if (side === 'inside' && !insideArea(region, s.c[0], s.c[1])) return false;
      return !s.hole || insideArea(s.hole, x, y);
    });
    const over = overTabs(g, near, p.r);
    if (over.length === 0) return tabTop;
    square[li] = true;
    // Begin where the bit goes all the way down, so no span runs over the start.
    const all = joinSpans([...spansFor[li]!, ...over, ...over.map(([a, b]) => [a + g.L, b + g.L] as const), ...over.map(([a, b]) => [a - g.L, b - g.L] as const)]);
    const clear = joinSpans([[-g.L, 0], [g.L, 2 * g.L], ...all]);
    let s0 = 0;
    if (all.some(([a, b]) => (a < 0 && b > 0) || (a < g.L && b > g.L))) {
      let widest = 0;
      for (let i = 1; i < clear.length; i++) {
        const gap = clear[i]![0] - clear[i - 1]![1];
        if (gap > widest) {
          widest = gap;
          s0 = (clear[i]![0] + clear[i - 1]![1]) / 2;
        }
      }
      if (widest < 1) return null;
    }
    const inLoop = over.map(([a, b]) => (a < 0 ? [a + g.L, b + g.L] : [a, b]) as [number, number]);
    const turned = s0 > 0 ? startAt(g, [...spansFor[li]!, ...inLoop].map(([a, b]) => (a >= g.L ? [a - g.L, b - g.L] : [a, b]) as [number, number]), s0) : { geo: g, spans: [...spansFor[li]!, ...inLoop] };
    geo[li] = turned.geo;
    spansFor[li] = joinSpans(turned.spans);
    return Math.max(tabTop, ...near.map((s) => s.top));
  });
  if (liftFor.some((z) => z === null)) return 'The part next to it is too close for tabs';
  if (wantTabs && shared.starts.length === 0) for (const g of geo) shared.starts.push(g.closed[0]!);
  for (let li = 0; li < geo.length; li++) {
    // The loop may start somewhere else now, clear of the tabs beside it.
    const pts = geo[li]!.closed.slice(0, -1);
    const spans = spansFor[li]!;
    const path = new LoopPath(pts);
    const L = path.length;
    const tabTop = liftFor[li]!;
    const run = wantTabs && !square[li] ? tabRun(tabs) : 0;
    const slopes = run > 0 ? { run, base: bottom, round: tabs!.shape === 'domed' } : null;
    const depths = passDepths(top, bottom, p.stepdown, p.evenPasses);
    if (!depths.length) continue;
    // Come down only to just above wood known to be gone, then feed down.
    // Below `top` only where that wood is known to be gone, as for a repeat of a finishing pass.
    out.travelTo(pts[0]![0], pts[0]![1], (p.clear ?? top) + APPROACH);
    let from = 0;
    let z0 = top;
    let slope = 0;
    for (const z of depths) {
      const ramp = p.ramp ? rampLength(z0 - z, L, p.r, p.ramp) : null;
      if (ramp === null) {
        out.plunge(z);
        follow(path, from, from + L, z, z, spans, tabTop, out, slopes);
        slope = 0;
        from += L;
      } else {
        // Slope down, then level for the rest of the lap. The next pass slopes
        // down over the same stretch, so it never takes more than one pass depth.
        if (z0 === top) out.plunge(z0);
        const lap = Math.max(ramp, L);
        follow(path, from, from + ramp, z0, z, spans, tabTop, out, slopes);
        if (lap > ramp) follow(path, from + ramp, from + lap, z, z, spans, tabTop, out, slopes);
        slope = Math.min(ramp, L);
        from += lap;
      }
      z0 = z;
    }
    // Clear what the last slope left standing.
    if (slope > 0) follow(path, from, from + slope, bottom, bottom, spans, tabTop, out, slopes);
    out.retract();
  }
  return null;
}

/**
 * Cut along the loop between two distances, going evenly from z0 to z1 and
 * rising over any tabs that stand higher than that.
 */
function follow(path: LoopPath, from: number, to: number, z0: number, z1: number, spans: readonly (readonly [number, number])[], tabTop: number, out: MoveList, slopes: Slopes | null = null) {
  if (slopes) return followSlopes(path, from, to, z0, z1, spans, tabTop, out, slopes);
  const L = path.length;
  const zAt = (s: number) => (to - from < 1e-9 ? z1 : z0 + ((z1 - z0) * (s - from)) / (to - from));
  const stops = [...path.stops(from, to), to];
  const edges: [number, number][] = [];
  if (Math.min(z0, z1) < tabTop - 1e-9)
    for (let lap = Math.floor(from / L); lap * L < to; lap++)
      for (const [a, b] of spans) {
        const s0 = Math.max(from, lap * L + a);
        const s1 = Math.min(to, lap * L + b);
        if (s0 < s1 - 1e-9) edges.push([s0, s1]);
      }
  // Where a slope goes below the tab's top part way along it.
  if (z0 > tabTop && z1 < tabTop) stops.push(from + ((to - from) * (z0 - tabTop)) / (z0 - z1));
  const all = [...stops, ...edges.flat()].sort((a, b) => a - b);
  const mid = (a: number, b: number) => edges.some(([e0, e1]) => (a + b) / 2 > e0 && (a + b) / 2 < e1);
  let at = from;
  for (const s of all) {
    if (s - at < 1e-7) continue;
    const onTab = mid(at, s);
    const h = (d: number) => (onTab ? Math.max(tabTop, zAt(d)) : zAt(d));
    // Up onto a tab, or down off it.
    out.cut(out.x, out.y, h(at));
    const [x, y] = path.at(s);
    if (h(s) < h(at) - 1e-9) out.ramp(x, y, h(s));
    else out.cut(x, y, h(s));
    at = s;
  }
  // Come down off a tab that ends right here, but not when stopping part way over one.
  const d = to - Math.floor(to / L) * L;
  const over = spans.some(([a, b]) => d > a + 1e-9 && d < b - 1e-9);
  out.cut(out.x, out.y, over ? Math.max(tabTop, z1) : z1);
}

/** Sloped tab sides: `run` long each, from `base` (the cut's bottom) up to the tab top, straight or rounded. */
interface Slopes {
  readonly run: number;
  readonly base: number;
  readonly round: boolean;
}

/**
 * The same, with tabs the bit climbs onto and comes down off along the cut
 * (Bill, 1-2), so it never stops to lift. A span [a, b] holds the slopes at
 * its ends and the full-height top between them.
 */
function followSlopes(
  path: LoopPath,
  from: number,
  to: number,
  z0: number,
  z1: number,
  spans: readonly (readonly [number, number])[],
  tabTop: number,
  out: MoveList,
  { run, base, round }: Slopes,
) {
  const L = path.length;
  const zAt = (s: number) =>
    to - from < 1e-9 ? z1 : z0 + ((z1 - z0) * (s - from)) / (to - from);
  const rise = (t: number) =>
    base + (tabTop - base) * (round ? Math.sin((t * Math.PI) / 2) : t);
  // Each tab's height along the cut, as corners joined by straight pieces.
  const tabs: [number, number][][] = [];
  const steps = round ? DOME_STEPS : 1;
  for (let lap = Math.floor(from / L) - 1; lap * L < to + L; lap++)
    for (const [a0, b0] of spans) {
      const a = lap * L + a0;
      const b = lap * L + b0;
      if (b < from - 1e-9 || a > to + 1e-9) continue;
      const r = Math.min(run, (b - a) / 2);
      const c: [number, number][] = [];
      for (let i = 0; i <= steps; i++)
        c.push([a + (r * i) / steps, rise(i / steps)]);
      for (let i = steps; i >= 0; i--)
        c.push([b - (r * i) / steps, rise(i / steps)]);
      tabs.push(c);
    }
  const corners = tabs.flat();
  const tabAt = (s: number): number => {
    let z = -Infinity;
    for (const c of tabs) {
      if (s < c[0]![0] - 1e-9 || s > c[c.length - 1]![0] + 1e-9) continue;
      for (let i = 1; i < c.length; i++) {
        const [sa, za] = c[i - 1]!;
        const [sb, zb] = c[i]!;
        if (s < sa - 1e-9 || s > sb + 1e-9) continue;
        z = Math.max(
          z,
          sb - sa < 1e-9
            ? Math.max(za, zb)
            : za + ((zb - za) * (s - sa)) / (sb - sa),
        );
      }
    }
    return z;
  };
  const h = (s: number) => Math.max(zAt(s), tabAt(s));
  const stops = [
    ...path.stops(from, to),
    to,
    // Only where the tab stands above the pass.
    ...corners.map(([s]) => s).filter((s) => s > from && s < to && tabAt(s) >= zAt(s) - 1e-9),
  ];
  // Where the pass's own height meets a tab's slope.
  for (const c of tabs)
    for (let i = 1; i < c.length; i++) {
      const [sa, za] = c[i - 1]!;
      const [sb, zb] = c[i]!;
      if (sb - sa < 1e-9) continue;
      const da = za - zAt(sa);
      const db = zb - zAt(sb);
      if (da * db < 0) {
        const s = sa + ((sb - sa) * da) / (da - db);
        if (s > from && s < to) stops.push(s);
      }
    }
  stops.sort((a, b) => a - b);
  let at = from;
  out.cut(out.x, out.y, h(from));
  for (const s of stops) {
    if (s - at < 1e-7) continue;
    const [x, y] = path.at(s);
    const z = h(s);
    if (z < out.z - 1e-9) out.ramp(x, y, z);
    else out.cut(x, y, z);
    at = s;
  }
}
