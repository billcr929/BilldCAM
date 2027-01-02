// Rest machining: a small end mill goes only where bigger ones left wood.
//
// What is left isn't guessed from settings. It is worked out from the moves of
// the toolpaths that are really cut before this one, as planned right now. So
// when a bigger bit's toolpath is changed, moved behind, turned off or deleted,
// its cut simply no longer counts, and the wood it would have taken is cut here
// in passes, like any other wood.
//
// The rule that keeps the bit safe: before the pass to height z, all wood the
// bit can touch stands no higher than the pass before. Each pass therefore
// clears everything still standing above its own height, never just what stands
// above the pocket's floor.

import type { Paths64 } from 'clipper2-ts';
import { MIN_AREA, SCALE, areaMm2, centre, meet, minus, offset, pieces, sweptByLines, unite } from './clip';
import { passDepths, type Move, type MoveList } from './moves';
import { pocket, type CutParams } from './pocket';

/** An end mill's cut made before this one. */
export interface EarlierCut {
  readonly moves: readonly Move[];
  /** Radius of its bit, mm. */
  readonly r: number;
}

/** Half the width of slivers that don't count as wood, mm: curves cut as short lines leave them along the walls. */
const SLIVER = 0.02;
/** Two floors this close are the same height, mm. */
const LEVEL = 1e-4;

interface Swept {
  readonly area: Paths64;
  readonly floor: number;
}

/** Worked out once per toolpath: later toolpaths may ask again. */
const sweeps = new WeakMap<readonly Move[], Swept | null>();

/** The area a toolpath really cut at its deepest level, from its moves. Null when it cut nothing. */
export function sweptFloor({ moves, r }: EarlierCut): Swept | null {
  const known = sweeps.get(moves);
  if (known !== undefined) return known;
  const floor = moves.reduce((z, m) => (m.kind === 'cut' ? Math.min(z, m.z) : z), Infinity);
  const low = (m: Move | undefined) => m !== undefined && m.z <= floor + LEVEL;
  const pt = (m: Move) => ({ x: Math.round(m.x * SCALE), y: Math.round(m.y * SCALE) });
  const lines: Paths64 = [];
  let open = false;
  moves.forEach((m, i) => {
    const from = moves[i - 1];
    if (m.kind === 'cut' && low(m) && low(from)) {
      if (open) lines[lines.length - 1]!.push(pt(m));
      else lines.push([pt(from!), pt(m)]);
      open = true;
    } else open = false;
  });
  const out = lines.length ? { area: unite(sweptByLines(lines, r)), floor } : null;
  sweeps.set(moves, out);
  return out;
}

export interface RestResult {
  readonly error: string | null;
  /** No wood is left that this bit can reach. */
  readonly nothing?: boolean;
  /** Nothing was cut this deep before, so it clears the whole floor. */
  readonly whole?: boolean;
}

/**
 * Clear what `earlier` cuts left of `region`, from the top of the stock down to
 * `bottom`. The first way down at every spot is at the plunge rate from above
 * the stock, never a rapid.
 */
export function restPocket(region: Paths64, stockTop: number, bottom: number, p: CutParams, earlier: readonly EarlierCut[], out: MoveList): RestResult {
  const allowed = offset(region, -p.r);
  if (areaMm2(allowed) < MIN_AREA) return { error: 'The bit is too big to fit' };
  const reach = offset(allowed, p.r);
  const cuts = earlier.flatMap((c) => sweptFloor(c) ?? []).filter((c) => c.floor < stockTop - LEVEL && areaMm2(meet(c.area, reach)) > MIN_AREA);

  // Passes with the same earlier cuts behind them have the same wood to clear.
  interface Run {
    readonly gone: number;
    /** Height of the pass before. */
    readonly above: number;
    readonly levels: number[];
    readonly wood: Paths64;
    /** Where the bit's centre touches that wood. */
    readonly centres: Paths64;
  }
  const runs: Run[] = [];
  let above = stockTop;
  for (const z of passDepths(stockTop, bottom, p.stepdown, p.evenPasses)) {
    const deep = cuts.filter((c) => c.floor <= z + LEVEL);
    const last = runs[runs.length - 1];
    // Going down, cuts only drop out, so the same number means the same ones.
    if (last && last.gone === deep.length) last.levels.push(z);
    else {
      const left = deep.length ? minus(reach, deep.reduce<Paths64>((all, c) => unite(all, c.area), [])) : reach;
      const wood = deep.length ? pieces(offset(offset(left, -SLIVER), SLIVER)).filter((w) => areaMm2(w) > 0.01).flat() : reach;
      runs.push({ gone: deep.length, above, levels: [z], wood, centres: deep.length ? meet(offset(wood, p.r - 0.02), allowed) : allowed });
    }
    above = z;
  }

  // Each spot is finished to the bottom before the next one, nearest first. A
  // spot at a lower pass holds all of the higher ones it touches, so nothing
  // tall is left beside the bit.
  const spots = pieces(runs.reduce<Paths64>((all, run) => unite(all, run.centres), [])).filter((s) => areaMm2(s) >= MIN_AREA);
  const todo = spots.map((area) => ({ area, at: centre(area) }));
  while (todo.length) {
    const far = (s: { at: readonly [number, number] }) => (Number.isNaN(out.x) ? 0 : Math.hypot(s.at[0] - out.x, s.at[1] - out.y));
    const next = todo.reduce((best, s, i) => (far(s) < far(todo[best]!) ? i : best), 0);
    const [spot] = todo.splice(next, 1);
    for (const run of runs) {
      for (const centres of pieces(meet(run.centres, spot!.area))) {
        if (areaMm2(centres) < MIN_AREA) continue;
        const error = pocket(region, run.above, bottom, { ...p, centres, wood: run.wood, clear: stockTop }, out, run.levels);
        if (error) return { error };
      }
    }
  }
  return { error: null, nothing: spots.length === 0, whole: !cuts.some((c) => c.floor <= bottom + LEVEL) };
}
