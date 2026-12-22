// Profile cuts: the tool runs along the outside or inside of an outline, in
// passes down to the bottom. Through-cuts can leave tabs: short bridges at the
// bottom that hold the part until the end.

import { areaPaths, type Path64, type Paths64 } from 'clipper2-ts';
import { MIN_AREA, SCALE, areaMm2, offset, pieces, simplifyLoops } from './clip';
import { APPROACH, passDepths, type MoveList, type Pt } from './moves';
import type { CutParams } from './pocket';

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
      const sp = tabSpans(g.L, tabs, p.r);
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
    const { closed, cum } = geo[li]!;
    const spans = spansFor[li]!;
    const at = (s: number): Pt => {
      let i = 1;
      while (i < cum.length - 1 && cum[i]! < s) i++;
      const t = (s - cum[i - 1]!) / Math.max(1e-12, cum[i]! - cum[i - 1]!);
      return [closed[i - 1]![0] + (closed[i]![0] - closed[i - 1]![0]) * t, closed[i - 1]![1] + (closed[i]![1] - closed[i - 1]![1]) * t];
    };
    const depths = passDepths(top, bottom, p.stepdown);
    depths.forEach((z, k) => {
      // Come down only to just above wood known to be gone, then plunge.
      if (k === 0) out.travelTo(closed[0]![0], closed[0]![1], Math.max(top, p.clear ?? top) + APPROACH);
      out.plunge(z);
      const inTabs = spans.length > 0 && z < tabTop - 1e-9;
      if (!inTabs) {
        for (let i = 1; i < closed.length; i++) out.cut(closed[i]![0], closed[i]![1], z);
        return;
      }
      // Walk the loop, rising over each tab.
      const marks = spans.flat();
      let si = 0;
      for (let i = 1; i < closed.length; i++) {
        while (si < marks.length && marks[si]! <= cum[i]! + 1e-9) {
          const [x, y] = at(marks[si]!);
          const entering = si % 2 === 0;
          out.cut(x, y, entering ? z : tabTop);
          out.cut(x, y, entering ? tabTop : z);
          si++;
        }
        out.cut(closed[i]![0], closed[i]![1], si % 2 === 1 ? tabTop : z);
      }
    });
    out.retract();
  }
  return null;
}
