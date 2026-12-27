// Turns runs of short straight moves back into arcs, for the G-code writer.
// The toolpath generators work with straight pieces (Clipper has no arcs); this
// finds the pieces that lie on one circle and replaces them with one G2/G3
// move, level or sloping down evenly (a helix). An arc is only used when every
// point and every piece it replaces stays within a few thousandths of a mm.

import type { Move } from './moves';

export interface Arc {
  readonly r: number;
  /** Distance from the middle of the chord to the centre; 0 at half a turn. */
  readonly h: number;
  readonly cw: boolean;
  /** How far round it goes, radians; never more than half a turn. */
  readonly sweep: number;
}

export interface ArcMove extends Move {
  readonly arc: Arc;
}

/** How far a replaced point may sit from the arc, mm. */
const POINT_TOL = 0.006;
/**
 * How far the arc may bulge past a straight piece it replaces, mm. The pieces
 * were cut from true curves to within 0.005 mm, then thinned by as much again.
 */
const BULGE_TOL = 0.012;
/** Pieces of a real curve; two lines meeting at a corner are never an arc. */
const MIN_PIECES = 3;
const MIN_R = 0.1;
/** Flatter than this is as good as straight. */
const MAX_R = 2000;
const MIN_CHORD = 0.05;

/**
 * Centre of an arc from its ends, or null when the ends are too close. It sits
 * square to the middle of the chord, so both ends are equally far from it.
 * `h` comes from the fit, never from the radius: near half a turn, rounding the
 * ends by 0.001 mm would move a centre worked out from the radius by 0.1 mm.
 */
export function arcCentre(ax: number, ay: number, bx: number, by: number, arc: { readonly h: number; readonly cw: boolean }): { x: number; y: number } | null {
  const dx = bx - ax;
  const dy = by - ay;
  const c = Math.hypot(dx, dy);
  if (c < MIN_CHORD / 2) return null;
  // Up to half a turn, the centre is on the left going counter-clockwise.
  const side = arc.cw ? -1 : 1;
  return { x: (ax + bx) / 2 - (side * arc.h * dy) / c, y: (ay + by) / 2 + (side * arc.h * dx) / c };
}

/** The arc through moves a (its start) to b (its end) of the list, or null if they don't lie on one. */
function arcThrough(p: readonly Move[], a: number, b: number): Arc | null {
  const s = p[a]!;
  const e = p[b]!;
  const c = Math.hypot(e.x - s.x, e.y - s.y);
  if (c < MIN_CHORD) return null;
  const mx = (s.x + e.x) / 2;
  const my = (s.y + e.y) / 2;
  // Left of the chord. The centre is h along it; least squares over the points between.
  const nx = -(e.y - s.y) / c;
  const ny = (e.x - s.x) / c;
  let top = 0;
  let bot = 0;
  for (let i = a + 1; i < b; i++) {
    const dx = p[i]!.x - mx;
    const dy = p[i]!.y - my;
    const v = dx * nx + dy * ny;
    top += (dx * dx + dy * dy - (c * c) / 4) * v;
    bot += 2 * v * v;
  }
  if (bot < 1e-12) return null;
  const h = top / bot;
  const r = Math.hypot(h, c / 2);
  if (r < MIN_R || r > MAX_R) return null;
  const cx = mx + nx * h;
  const cy = my + ny * h;
  // Every piece turns the same way, stays close to the circle, and slopes evenly.
  let sweep = 0;
  let sign = 0;
  const turns: number[] = [];
  for (let i = a; i < b; i++) {
    const ux = p[i]!.x - cx;
    const uy = p[i]!.y - cy;
    const vx = p[i + 1]!.x - cx;
    const vy = p[i + 1]!.y - cy;
    if (Math.abs(Math.hypot(vx, vy) - r) > POINT_TOL) return null;
    const t = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    if (t === 0 || (sign && Math.sign(t) !== sign)) return null;
    sign = Math.sign(t);
    if (r * (1 - Math.cos(t / 2)) > BULGE_TOL) return null;
    sweep += Math.abs(t);
    turns.push(sweep);
  }
  // Past half a turn the centre changes sides; the caller starts another arc instead.
  if (sweep > Math.PI + 1e-9 || h * sign < -1e-9) return null;
  for (let i = a + 1; i < b; i++) if (Math.abs(s.z + ((e.z - s.z) * turns[i - a - 1]!) / sweep - p[i]!.z) > POINT_TOL) return null;
  return { r, h: Math.abs(h), cw: sign < 0, sweep };
}

/** Replace runs of short moves that follow a circle with arcs. Everything else is kept as it is. */
export function fitArcs(moves: readonly Move[]): (Move | ArcMove)[] {
  const out: (Move | ArcMove)[] = [];
  if (moves.length) out.push(moves[0]!);
  let i = 0;
  while (i < moves.length - 1) {
    const kind = moves[i + 1]!.kind;
    let best: Arc | null = null;
    let end = i + 1;
    if (kind === 'cut' || kind === 'ramp') {
      let same = i + 1;
      while (same + 1 < moves.length && moves[same + 1]!.kind === kind && moves[same + 1]!.feed === moves[i + 1]!.feed) same++;
      for (let j = i + MIN_PIECES; j <= same; j++) {
        const arc = arcThrough(moves, i, j);
        if (!arc) break;
        best = arc;
        end = j;
      }
    }
    out.push(best ? { ...moves[end]!, arc: best } : moves[end]!);
    i = end;
  }
  return out;
}
