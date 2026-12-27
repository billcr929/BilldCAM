// Pocket clearing: rings offset inward from the walls, cut from the middle out
// so the last ring of every pass runs along the walls and leaves them clean.
//
// Each pass: ramp down in the middle (see ramp.ts), cut each ring, step out to the next ring
// along a straight move that stays inside the area the tool may be in, and
// finish on the wall ring. The next pass starts from there. Nothing ever goes
// outside the area shrunk by the tool radius, so walls can't be gouged.

import { PointInPolygonResult, areaPaths, pointInPolygon, type Path64, type Paths64 } from 'clipper2-ts';
import { MIN_AREA, SCALE, areaMm2, meet, minus, offset, pieces, simplifyLoops, sweptByLoops } from './clip';
import { APPROACH, passDepths, type MoveList, type Pt } from './moves';
import { LoopPath, helixLoop, rampAlong, rampLength, type Ramp } from './ramp';

export interface CutParams {
  /** Tool radius, mm. */
  readonly r: number;
  /** Distance between rings, mm. */
  readonly stepover: number;
  /** Deepest single pass, mm. */
  readonly stepdown: number;
  /**
   * Climb: with the spindle turning clockwise (M3), the material is on the
   * tool's right as it moves: clockwise around a part, counter-clockwise
   * around the inside of a pocket.
   */
  readonly climb: boolean;
  /** How to get down into the material; null or left out: straight down. */
  readonly ramp?: Ramp | null;
  /**
   * Height down to which the area is known to be clear before this cut (the
   * stock top for a first cut). Rapids never come lower than this or the
   * last finished pass.
   */
  readonly clear?: number;
  /** Where the bit's centre may go, when that isn't just the region shrunk by its radius (3D roughing). */
  readonly centres?: Paths64;
  /** The wood there is to clear, when some is already gone (rest machining). */
  readonly wood?: Paths64;
}

interface Loop {
  pts: Pt[];
  /** Order to cut in: larger first. */
  rank: number;
}

const toPts = (p: Path64): Pt[] => p.map((q) => [q.x / SCALE, q.y / SCALE] as const);

/** Outer walls have material outside; island walls have it inside. Material goes on the right for climb. */
function orient(path: Path64, isHole: boolean, climb: boolean): Pt[] {
  const ccw = areaPaths([path]) > 0;
  // Counter-clockwise puts the loop's inside on the left.
  const wantCcw = isHole ? !climb : climb;
  const pts = toPts(path);
  return ccw === wantCcw ? pts : pts.reverse();
}

/** True when a point is inside the area (on the edge counts). */
export function insideArea(area: Paths64, x: number, y: number): boolean {
  const pt = { x: Math.round(x * SCALE), y: Math.round(y * SCALE) };
  let n = 0;
  for (const path of area) {
    const r = pointInPolygon(pt, path);
    if (r === PointInPolygonResult.IsOn) return true;
    if (r === PointInPolygonResult.IsInside) n++;
  }
  return n % 2 === 1;
}

/** True when the straight move from a to b stays inside the area. */
export function segmentInside(area: Paths64, a: Pt, b: Pt): boolean {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const n = Math.max(1, Math.ceil(len / 0.25));
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    if (!insideArea(area, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)) return false;
  }
  return true;
}

/** Start a closed loop at its point nearest p. */
function rotateTo(pts: Pt[], p: Pt): Pt[] {
  let best = 0;
  let bd = Infinity;
  pts.forEach((q, i) => {
    const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
    if (d < bd) {
      bd = d;
      best = i;
    }
  });
  return [...pts.slice(best), ...pts.slice(0, best)];
}

/** Half the width of a leftover too thin to be wood, mm: curves rounded to short lines leave these along long walls. */
const HAIRLINE = 0.01;

/**
 * True when it is plain that the rings cut everything within reach: the usual
 * case. Taking the bands off one after the other, from the outside in, leaves
 * little to work with each time. All of them in one go, as the full answer
 * needs, takes seconds for a big round pocket. The two round corners
 * differently by a thousandth or so, so anything near the limits isn't plain.
 */
function allCut(reach: Paths64, loops: readonly { rank: number; path: Path64 }[], r: number): boolean {
  const bands = new Map<number, Paths64>();
  for (const { rank, path } of loops) bands.set(rank, [...(bands.get(rank) ?? []), path]);
  let rest = reach;
  for (const [, band] of [...bands].sort(([a], [b]) => a - b)) rest = minus(rest, sweptByLoops(band, r));
  return pieces(rest).every((piece) => areaMm2(piece) < 0.005 || areaMm2(offset(piece, -HAIRLINE / 2)) === 0);
}

/** The rings of one pass, in cutting order, or why the area can't be pocketed. */
export function pocketRings(region: Paths64, p: CutParams): { loops: Pt[][]; allowed: Paths64 } | string {
  const allowed = p.centres ?? offset(region, -p.r);
  if (areaMm2(allowed) < MIN_AREA) return 'The bit is too big to fit';
  const loops: Loop[] = [];
  for (let k = 0; ; k++) {
    const ring = k === 0 ? allowed : offset(allowed, -k * p.stepover);
    if (areaMm2(ring) < 1e-6) break;
    for (const piece of pieces(ring)) simplifyLoops(piece).forEach((path, i) => loops.push({ pts: orient(path, i > 0, p.climb), rank: k }));
    if (k > 10000) return 'Too many rings';
  }
  // Wood the rings miss (corners where an offset pinches off, or strips
  // between rings when the stepover is over half the bit) is cleared with
  // rings of its own, until nothing the tool can reach is left standing.
  const reach = p.wood ? meet(offset(allowed, p.r), p.wood) : offset(allowed, p.r);
  const toPaths = (ls: readonly Loop[]) => ls.map((l) => l.pts.map(([x, y]) => ({ x: Math.round(x * SCALE), y: Math.round(y * SCALE) })));
  for (let round = 0; ; round++) {
    if (round === 0 && allCut(reach, loops.map((l) => ({ rank: l.rank, path: toPaths([l])[0]! })), p.r)) break;
    const left = pieces(minus(reach, sweptByLoops(toPaths(loops), p.r))).filter((piece) => areaMm2(piece) > 0.01 && areaMm2(offset(piece, -HAIRLINE)) > 0);
    if (left.length === 0) break;
    if (round >= 8) return 'The stepover is too large to clear this pocket';
    for (const piece of left) {
      // Where the tool centre can stand and still touch this bit of wood.
      const centres = meet(offset(piece, p.r - 0.02), allowed);
      const add = (ring: Paths64) => {
        for (const tp of pieces(ring)) simplifyLoops(tp).forEach((path, i) => loops.push({ pts: orient(path, i > 0, p.climb), rank: 0.5 - round * 0.01 }));
      };
      let k = 0;
      for (; k <= 1000; k++) {
        const ring = k === 0 ? centres : offset(centres, -k * p.stepover);
        if (areaMm2(ring) < 1e-6) break;
        add(ring);
      }
      // Finish down the middle: a ring just before the area closes up runs
      // along the centre of a strip too narrow for another full step.
      if (k > 0) {
        let lo = (k - 1) * p.stepover;
        let hi = k * p.stepover;
        for (let it = 0; it < 10; it++) {
          const mid = (lo + hi) / 2;
          if (areaMm2(offset(centres, -mid)) < 1e-6) hi = mid;
          else lo = mid;
        }
        if (lo - (k - 1) * p.stepover > 0.05) add(offset(centres, -lo));
      }
    }
  }
  loops.sort((a, b) => b.rank - a.rank);
  // Within one rank, go to the nearest ring next.
  const ordered: Pt[][] = [];
  let at: Pt | null = null;
  let i = 0;
  while (i < loops.length) {
    let j = i;
    while (j < loops.length && loops[j]!.rank === loops[i]!.rank) j++;
    const group = loops.slice(i, j);
    while (group.length) {
      let best = 0;
      if (at) {
        let bd = Infinity;
        group.forEach((l, gi) => {
          for (const q of l.pts) {
            const d = (q[0] - at![0]) ** 2 + (q[1] - at![1]) ** 2;
            if (d < bd) {
              bd = d;
              best = gi;
            }
          }
        });
      }
      const l = group.splice(best, 1)[0]!;
      const pts: Pt[] = at ? rotateTo(l.pts, at) : l.pts;
      ordered.push(pts);
      at = pts[0]!;
    }
    i = j;
  }
  return { loops: ordered, allowed };
}

/**
 * Get from the bottom of the last pass (z0) down to z at the start of a ring,
 * by ramping along the ring, else down a helix, else straight down. The bit is
 * brought to the ramp's start by `goTo`, at a height where nothing is left to cut.
 */
function enter(pts: Pt[], z0: number, z: number, p: CutParams, allowed: Paths64, goTo: (at: Pt) => void, out: MoveList) {
  const start = pts[0]!;
  if (p.ramp && z0 - z > 1e-9) {
    const path = new LoopPath(pts);
    // A tiny ring is a poor ramp: a helix nearly as wide as the bit is gentler.
    if (path.length < Math.PI * p.r) {
      const helix = helixFor(pts, p, allowed);
      const len = helix && rampLength(z0 - z, helix.length, p.r, p.ramp);
      if (helix && len) {
        goTo(helix.at(-len));
        out.plunge(z0);
        rampAlong(helix, 0, len, z0, z, out);
        // Once round flat to clear the slope, then to the ring.
        for (const s of [...helix.stops(0, helix.length), helix.length]) out.cut(...helix.at(s), z);
        out.cut(start[0], start[1], z);
        return;
      }
    }
    const len = rampLength(z0 - z, path.length, p.r, p.ramp);
    if (len !== null) {
      // Ends at the ring's start, so the flat lap that follows clears the slope.
      goTo(path.at(-len));
      out.plunge(z0);
      rampAlong(path, 0, len, z0, z, out);
      return;
    }
  }
  goTo(start);
  out.plunge(z);
}

/** The widest helix round a small ring that stays inside the area, or null. Narrower than the bit, so it leaves no core. */
function helixFor(pts: Pt[], p: CutParams, allowed: Paths64): LoopPath | null {
  const cx = pts.reduce((s, q) => s + q[0], 0) / pts.length;
  const cy = pts.reduce((s, q) => s + q[1], 0) / pts.length;
  const area = pts.reduce((s, a, i) => s + a[0] * pts[(i + 1) % pts.length]![1] - pts[(i + 1) % pts.length]![0] * a[1], 0);
  for (const k of [0.8, 0.6, 0.4]) {
    const h = helixLoop(cx, cy, k * p.r, area > 0, pts[0]!);
    if (h.pts.every(([x, y]) => insideArea(allowed, x, y)) && segmentInside(allowed, h.pts[0]!, pts[0]!)) return h;
  }
  return null;
}

/**
 * Clear `region` from `top` down to `bottom`. `levels` replaces the evenly
 * spaced passes (a floor finish cuts only at the bottom). Returns why it
 * can't, or null.
 */
export function pocket(region: Paths64, top: number, bottom: number, p: CutParams, out: MoveList, levels?: readonly number[]): string | null {
  const rings = pocketRings(region, p);
  if (typeof rings === 'string') return rings;
  const { loops, allowed } = rings;
  const linkArea = offset(allowed, 0.005);
  // Rapids come down to just above wood known to be gone: before the first
  // pass that is `clear` (never below the start), then the last finished pass.
  let approach = Math.max(top, p.clear ?? top) + APPROACH;
  let above = top;
  for (const z of levels ?? passDepths(top, bottom, p.stepdown)) {
    loops.forEach((pts, i) => {
      const start = pts[0]!;
      // Within a pass a link stays down only for a short step to the next ring: a
      // long one would slot full width across wood not cut yet, so it lifts. (The
      // first ring of the next pass is reached across the floor just cleared.)
      const linked = (to: Pt) => !Number.isNaN(out.z) && out.z < out.safe - 1e-9 && segmentInside(linkArea, [out.x, out.y], to);
      const near = (to: Pt) => Math.hypot(to[0] - out.x, to[1] - out.y) <= 2 * p.stepover + 1e-6;
      if (i > 0 && near(start) && linked(start)) out.cut(start[0], start[1], z);
      else {
        // The first ring starts from the last pass's floor when it can; others come down from above.
        const goTo = (to: Pt) => (i === 0 && linked(to) ? out.cut(to[0], to[1]) : out.travelTo(to[0], to[1], approach));
        enter(pts, above, z, p, allowed, goTo, out);
      }
      for (let k = 1; k < pts.length; k++) out.cut(pts[k]![0], pts[k]![1], z);
      out.cut(start[0], start[1], z);
    });
    approach = Math.min(approach, z + APPROACH);
    above = z;
  }
  out.retract();
  return null;
}
