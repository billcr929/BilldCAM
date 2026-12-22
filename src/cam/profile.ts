// Profile cuts: the tool runs along the outside or inside of an outline, in
// passes down to the bottom. Through-cuts can leave tabs: short bridges at the
// bottom that hold the part until the end. Passes ramp down along the outline
// (see ramp.ts), so the bit spirals down instead of plunging.

import { areaPaths, type Path64, type Paths64 } from 'clipper2-ts';
import { MIN_AREA, SCALE, areaMm2, offset, pieces, simplifyLoops } from './clip';
import { APPROACH, passDepths, type MoveList, type Pt } from './moves';
import { insideArea, type CutParams } from './pocket';
import { LoopPath, rampLength } from './ramp';

export interface Tabs {
  readonly count: number;
  /** Length of material each tab leaves, mm. */
  readonly width: number;
  readonly height: number;
}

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
  let i = 1;
  while (i < g.cum.length - 1 && g.cum[i]! < s) i++;
  const a = g.closed[i - 1]!;
  const b = g.closed[i]!;
  const l = Math.max(1e-12, g.cum[i]! - g.cum[i - 1]!);
  const t = Math.max(0, Math.min(1, (s - g.cum[i - 1]!) / l));
  return { p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], dir: [(b[0] - a[0]) / l, (b[1] - a[1]) / l] };
}

/**
 * A tab holds only if the rest of the loop stays clear of its wood. Near an
 * inside corner the pass along the other side cuts it away, so such tabs
 * slide along the loop until they hold. Null if one can't be placed.
 */
function keepOffCorners(g: LoopGeo, spans: [number, number][], region: Paths64, side: 'outside' | 'inside', r: number): [number, number][] | null {
  // Which way the material lies: the same side all along a loop.
  const inPart = (q: Pt) => insideArea(region, q[0], q[1]) === (side === 'outside');
  let vote = 0;
  for (let i = 0; i < 16; i++) {
    const { p: q, dir } = pointAt(g, ((i + 0.5) * g.L) / 16);
    vote += inPart([q[0] - dir[1] * (r + 0.3), q[1] + dir[0] * (r + 0.3)]) ? 1 : -1;
  }
  const ms = vote >= 0 ? 1 : -1;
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
  const holds = (from: number, to: number): boolean => {
    for (const k of corners) if ((k >= from - r && k <= to + r) || circ(k, from) < r || circ(k, to) < r) return false;
    const s = (from + to) / 2;
    const { p: c, dir } = pointAt(g, s);
    // The tab's wood, just past the wall on the material side.
    const w: Pt = [c[0] - dir[1] * ms * (r + 0.3), c[1] + dir[0] * ms * (r + 0.3)];
    for (let t = 0; t < g.L; t += 0.2) {
      if (t > from - 0.05 && t < to + 0.05) continue;
      const q = pointAt(g, t).p;
      if (Math.hypot(q[0] - w[0], q[1] - w[1]) < r - 0.05) return false;
    }
    return true;
  };
  const out: [number, number][] = [];
  const room = spans.length > 0 ? (0.8 * g.L) / (2 * spans.length) : 0;
  for (const [a, b] of spans) {
    const w = b - a;
    let placed: [number, number] | null = null;
    for (let k = 0; k <= room && !placed; k += 0.5) {
      for (const d of k === 0 ? [0] : [k, -k]) {
        const from = a + d;
        if (from < w / 2 || from + w > g.L - w / 2) continue;
        if (holds(from, from + w)) {
          placed = [from, from + w];
          break;
        }
      }
    }
    if (!placed) return null;
    out.push(placed);
  }
  return out;
}

/** Arc-length spans [from, to] along a loop of length L where tabs stand. */
export function tabSpans(L: number, tabs: Tabs, r: number): [number, number][] {
  const span = tabs.width + 2 * r;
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
  shared?: TabPlan,
): string | null {
  const raw = profileLoops(region, side, p);
  if (typeof raw === 'string') return raw;
  const tabTop = bottom + (tabs?.height ?? 0);
  const wantTabs = tabs !== null && tabs.count > 0;
  // Finish passes start where the roughing started, so their tabs line up.
  const loops = shared && shared.starts.length > 0 ? raw.map((pts) => {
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
  const geo = loops.map((pts) => {
    const closed = [...pts, pts[0]!];
    const cum = [0];
    for (let i = 1; i < closed.length; i++) cum.push(cum[i - 1]! + Math.hypot(closed[i]![0] - closed[i - 1]![0], closed[i]![1] - closed[i - 1]![1]));
    return { closed, cum, L: cum[cum.length - 1]! };
  });
  const spansFor: [number, number][][] = geo.map(() => []);
  if (wantTabs && shared && shared.centres.length > 0) {
    // Each tab goes on the loop it is nearest, at the matching place.
    for (const c of shared.centres) {
      let bi = -1;
      let bp = { s: 0, d: Infinity };
      geo.forEach((g, i) => {
        const pr = project(g.closed, g.cum, c);
        if (pr.d < bp.d) {
          bp = pr;
          bi = i;
        }
      });
      if (bi < 0) continue;
      const L = geo[bi]!.L;
      const h = Math.min(shared.span, L) / 2;
      const from = Math.max(0, Math.min(L - 2 * h, bp.s - h));
      spansFor[bi]!.push([from, from + 2 * h]);
    }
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
    const span = tabs.width + 2 * p.r;
    for (let li = 0; li < geo.length; li++) {
      const g = geo[li]!;
      const sp = keepOffCorners(g, tabSpans(g.L, tabs, p.r), region, side, p.r);
      if (sp === null) return 'A tab would land at an inside corner and be cut away. Use fewer tabs.';
      if (sp.length < tabs.count) return sp.length === 0 ? 'No tabs fit on this shape. Turn tabs off.' : `Only ${sp.length} of ${tabs.count} tabs fit on this shape`;
      spansFor[li] = sp;
    }
    if (shared) {
      shared.span = span;
      geo.forEach((g, li) => {
        shared.starts.push(g.closed[0]!);
        for (const [a, b] of spansFor[li]!) {
          const c = (a + b) / 2;
          let i = 1;
          while (i < g.cum.length - 1 && g.cum[i]! < c) i++;
          const t = (c - g.cum[i - 1]!) / Math.max(1e-12, g.cum[i]! - g.cum[i - 1]!);
          shared.centres.push([g.closed[i - 1]![0] + (g.closed[i]![0] - g.closed[i - 1]![0]) * t, g.closed[i - 1]![1] + (g.closed[i]![1] - g.closed[i - 1]![1]) * t]);
        }
      });
    }
  }
  for (let li = 0; li < geo.length; li++) {
    const pts = loops[li]!;
    const spans = spansFor[li]!;
    const path = new LoopPath(pts);
    const L = path.length;
    const depths = passDepths(top, bottom, p.stepdown);
    if (!depths.length) continue;
    // Come down only to just above wood known to be gone, then feed down.
    out.travelTo(pts[0]![0], pts[0]![1], Math.max(top, p.clear ?? top) + APPROACH);
    let from = 0;
    let z0 = top;
    let slope = 0;
    for (const z of depths) {
      const ramp = p.ramp ? rampLength(z0 - z, L, p.r, p.ramp) : null;
      if (ramp === null) {
        out.plunge(z);
        follow(path, from, from + L, z, z, spans, tabTop, out);
        slope = 0;
        from += L;
      } else {
        // Slope down, then level for the rest of the lap. The next pass slopes
        // down over the same stretch, so it never takes more than one pass depth.
        if (z0 === top) out.plunge(z0);
        const lap = Math.max(ramp, L);
        follow(path, from, from + ramp, z0, z, spans, tabTop, out);
        if (lap > ramp) follow(path, from + ramp, from + lap, z, z, spans, tabTop, out);
        slope = Math.min(ramp, L);
        from += lap;
      }
      z0 = z;
    }
    // Clear what the last slope left standing.
    if (slope > 0) follow(path, from, from + slope, bottom, bottom, spans, tabTop, out);
    out.retract();
  }
  return null;
}

/**
 * Cut along the loop between two distances, going evenly from z0 to z1 and
 * rising over any tabs that stand higher than that.
 */
function follow(path: LoopPath, from: number, to: number, z0: number, z1: number, spans: readonly (readonly [number, number])[], tabTop: number, out: MoveList) {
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
