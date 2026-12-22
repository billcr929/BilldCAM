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
): string | null {
  const loops = profileLoops(region, side, p);
  if (typeof loops === 'string') return loops;
  const tabTop = bottom + (tabs?.height ?? 0);
  for (const pts of loops) {
    const closed = [...pts, pts[0]!];
    const cum = [0];
    for (let i = 1; i < closed.length; i++) cum.push(cum[i - 1]! + Math.hypot(closed[i]![0] - closed[i - 1]![0], closed[i]![1] - closed[i - 1]![1]));
    const L = cum[cum.length - 1]!;
    const spans = tabs && tabs.count > 0 ? tabSpans(L, tabs, p.r) : [];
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
