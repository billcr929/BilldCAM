// Tabs between neighbours. A tab only holds if the wood it runs into stays.
// Between two parts closer than two bit widths, each part's cut runs through
// the wood the other's tabs stand in. So every cut lifts over the tabs of the
// cuts beside it, and the tab becomes a bridge from one part to the other.
// Last, a check on what is left: each part with tabs must still hang on to the
// edge of the stock, through scrap or through its neighbours.

import { getBoundsPaths, type Paths64, type Point64 } from 'clipper2-ts';
import { MIN_AREA, SCALE, areaMm2, meet, minus, offset, pieces, rectPaths, sweptByLines } from './clip';
import type { Move, Pt } from './moves';
import { insideArea } from './pocket';
import type { StockBox } from './stock';

/** How far (mm) a tab reaches past the far side of a neighbour's cut, so scrap thinner than this isn't relied on. */
export const ANCHOR = 3;

/** Wood thinner than this (mm) at the bottom of the stock holds nothing. */
const SKIN = 0.5;

/** The strip of wood one tab needs: across the cut and on into what it holds on to. */
export interface TabStrip {
  /** Its middle, on the path that made it. */
  readonly c: Pt;
  /** Along the path, and across it away from the wood it holds. Unit length. */
  readonly along: Pt;
  readonly out: Pt;
  /** Half the tab's length along the path, mm. */
  readonly half: number;
  /** How far it reaches from the path: back to the wall, and out the other way, mm. */
  readonly back: number;
  readonly reach: number;
  /** Height of the tab's top. */
  readonly top: number;
  /** For a cut round the inside of a hole: the hole. Its tabs matter only to cuts in there. */
  readonly hole: Paths64 | null;
}

export function tabStrip(c: Pt, along: Pt, out: Pt, width: number, r: number, top: number, hole: Paths64 | null): TabStrip {
  return { c, along, out, half: width / 2, back: r, reach: 2 * r + ANCHOR, top, hole };
}

/** How far a point is from a tab's strip, mm; 0 inside it. */
export function stripDistance(s: TabStrip, x: number, y: number): number {
  const dx = x - s.c[0];
  const dy = y - s.c[1];
  const u = Math.abs(dx * s.along[0] + dy * s.along[1]) - s.half;
  const v = dx * s.out[0] + dy * s.out[1];
  return Math.hypot(Math.max(u, 0), Math.max(-s.back - v, v - s.reach, 0));
}

/** Overlapping spans joined into one, in order. */
export function joinSpans(spans: readonly (readonly [number, number])[]): [number, number][] {
  const out: [number, number][] = [];
  for (const [a, b] of [...spans].sort((p, q) => p[0] - q[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** What a toolpath cuts, for working out what is still held at the end. */
export interface Finished {
  readonly moves: readonly Move[];
  readonly r: number;
}

/**
 * Which of `parts` have come loose once everything is cut: nothing near
 * the bottom ties them to the edge of the stock any more.
 */
export function looseParts(parts: readonly Paths64[], cuts: readonly Finished[], stock: StockBox, tabHeight: number): boolean[] {
  // Low down, so a part cleared thinner than its tabs still counts as held by them.
  const level = stock.bottom + Math.min(tabHeight / 2, SKIN);
  const block = rectPaths(stock.minX, stock.minY, stock.maxX, stock.maxY);
  let left = block;
  const frame = { minX: stock.minX * SCALE, minY: stock.minY * SCALE, maxX: stock.maxX * SCALE, maxY: stock.maxY * SCALE };
  // Toolpaths with the same bit are swept together, which is much quicker with many holes.
  const sweeps = new Map<number, { lines: Paths64; done: Set<string> }>();
  for (const { moves, r } of cuts) {
    // Deeper passes run along the same lines: each stretch counts once.
    const { lines, done } = sweeps.get(r) ?? { lines: [], done: new Set<string>() };
    sweeps.set(r, { lines, done });
    let on = false;
    for (let i = 1; i < moves.length; i++) {
      const a = moves[i - 1]!;
      const b = moves[i]!;
      if (b.kind === 'rapid' || a.z >= level || b.z >= level) {
        on = false;
        // Straight down and out again: a drilled hole.
        if (b.kind === 'plunge' && b.z < level && moves[i + 1]?.kind === 'rapid') lines.push([{ x: Math.round(b.x * SCALE), y: Math.round(b.y * SCALE) }]);
        continue;
      }
      const [p, q] = [a, b].map((m) => ({ x: Math.round(m.x * SCALE), y: Math.round(m.y * SCALE) })) as [Point64, Point64];
      const key = p.x < q.x || (p.x === q.x && p.y <= q.y) ? `${p.x},${p.y},${q.x},${q.y}` : `${q.x},${q.y},${p.x},${p.y}`;
      if (done.has(key)) {
        on = false;
        continue;
      }
      done.add(key);
      if (!on) lines.push([p]);
      lines[lines.length - 1]!.push(q);
      on = true;
    }
  }
  // A hair wider, so a skin left by rounding holds nothing.
  for (const [r, { lines }] of sweeps) if (lines.length) left = minus(left, sweptByLines(lines, r + 0.02));
  const onEdge = (p: Paths64) => p[0]!.some((q) => q.x <= frame.minX + 20 || q.y <= frame.minY + 20 || q.x >= frame.maxX - 20 || q.y >= frame.maxY - 20);
  const tied = pieces(left).filter(onEdge).flat();
  // Many parts are checked at once, except any that stand inside another's outline.
  const loose = parts.map(() => true);
  const boxes = parts.map((p) => getBoundsPaths(p));
  const groups: number[][] = [];
  boxes.forEach((b, i) => {
    const free = groups.find((g) => g.every((k) => b.left > boxes[k]!.right || boxes[k]!.left > b.right || b.top > boxes[k]!.bottom || boxes[k]!.top > b.bottom));
    if (free) free.push(i);
    else groups.push([i]);
  });
  for (const group of groups) {
    const held = pieces(meet(tied, group.flatMap((i) => offset(parts[i]!, -0.1)))).filter((p) => areaMm2(p) > MIN_AREA);
    for (const i of group) {
      // A part off the stock has no wood to come loose.
      loose[i] = !held.some((p) => insideArea(parts[i]!, p[0]![0]!.x / SCALE, p[0]![0]!.y / SCALE)) && areaMm2(meet(block, parts[i]!)) > MIN_AREA;
    }
  }
  return loose;
}
