// Pocket clearing: rings offset inward from the walls, cut from the middle out
// so the last ring of every pass runs along the walls and leaves them clean.
//
// Each pass: ramp down in the middle (see ramp.ts), cut the rings in the order
// pocketOrder.ts works out, staying down between them, and finish on the wall
// rings. The next pass starts from there. Nothing ever goes outside the area
// shrunk by the tool radius, so walls can't be gouged.

import { PointInPolygonResult, areaPaths, pointInPolygon, type Path64, type Paths64 } from 'clipper2-ts';
import { MIN_AREA, SCALE, areaMm2, meet, minus, offset, pieces, rememberFor, simplifyLoops, sweptByLoops } from './clip';
import { APPROACH, passDepths, type MoveList, type Pt } from './moves';
import { orderRings, type Ring, type RingOrder } from './pocketOrder';
import { LoopPath, helixLoop, rampAlong, rampLength, type Ramp } from './ramp';

export interface CutParams {
  /** Tool radius, mm. */
  readonly r: number;
  /** Distance between rings, mm. */
  readonly stepover: number;
  /** Deepest single pass, mm. */
  readonly stepdown: number;
  /** All passes the same depth, instead of `stepdown` each and a smaller last one. */
  readonly evenPasses?: boolean;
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
  /** Feed, plunge and rapid rates, mm/min, to choose between staying down and lifting. Left out: always lift past a short step. */
  readonly rates?: { readonly feed: number; readonly plunge: number; readonly rapid: number };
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

/** The rings of one pass, in no order, or why the area can't be pocketed. */
export function pocketRings(region: Paths64, p: CutParams): { loops: Ring[]; allowed: Paths64 } | string {
  const allowed = p.centres ?? offset(region, -p.r);
  if (areaMm2(allowed) < MIN_AREA) return 'The bit is too big to fit';
  const loops: Ring[] = [];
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
  const toPaths = (ls: readonly Ring[]) => ls.map((l) => l.pts.map(([x, y]) => ({ x: Math.round(x * SCALE), y: Math.round(y * SCALE) })));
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
  return { loops, allowed };
}

/**
 * Get from the bottom of the last pass (z0) down to z at the start of a ring,
 * by ramping along the ring, else down a helix, else straight down. The bit is
 * brought to the ramp's start by `goTo`, at a height where nothing is left to cut.
 */
function enter(pts: readonly Pt[], z0: number, z: number, p: CutParams, allowed: Paths64, goTo: (at: Pt) => void, out: MoveList) {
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
function helixFor(pts: readonly Pt[], p: CutParams, allowed: Paths64): LoopPath | null {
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
  const passes = levels ?? passDepths(top, bottom, p.stepdown, p.evenPasses);
  // Parts of the pocket the bit can't get between are finished one at a time, nearest next.
  const todo = pieces(rings.allowed).map((area) => ({ area, loops: [] as Ring[] }));
  for (const loop of rings.loops) {
    const [x, y] = loop.pts[0]!;
    // A ring on the very edge can round to just outside.
    (todo.find((t) => insideArea(t.area, x, y)) ?? todo.find((t) => insideArea(offset(t.area, 0.01), x, y)) ?? todo[0]!).loops.push(loop);
  }
  while (todo.length) {
    const far = (t: (typeof todo)[number]) => (Number.isNaN(out.x) || !t.loops.length ? 0 : Math.min(...t.loops.map((l) => Math.hypot(l.pts[0]![0] - out.x, l.pts[0]![1] - out.y))));
    const away = todo.map(far);
    const [{ area, loops }] = todo.splice(away.indexOf(Math.min(...away)), 1) as [(typeof todo)[number]];
    if (!loops.length) continue;
    const linkArea = offset(area, 0.005);
    const order = rememberFor(
      `order ${p.r} ${p.stepover} ${p.climb} ${p.wood !== undefined}`,
      [rings.allowed, area, p.wood ?? []],
      () => orderRings(loops, { r: p.r, stepover: p.stepover, inside: (a, b) => segmentInside(linkArea, a, b), wood: p.wood }),
      (o) => o.tracks.reduce((n, t) => n + t.pts.length + (t.via?.length ?? 0), 0),
    );
    clearArea(order, linkArea, area, passes, top, p, out);
  }
  out.retract();
  return null;
}

/**
 * Bill (1-2): rapids stop above the stock top, so coming back down is fed at
 * the plunge rate. Across floor the last pass cleared, feeding straight over
 * is quicker than lifting whenever it takes less time than the lift, the trip
 * at rapid and the plunge back down. Not for rest machining or 3D roughing,
 * where that floor may be another toolpath's.
 */
function staysDown(d: number, out: MoveList, p: CutParams): boolean {
  if (!p.rates || p.wood || p.centres) return false;
  const { feed, plunge, rapid } = p.rates;
  const floor = out.rapidFloor;
  const lift = (out.safe - out.z + d + out.safe - floor) / rapid + Math.max(0, floor - out.z) / plunge;
  return d / feed < lift;
}

/** Every pass of one area the bit can go all over without lifting. */
function clearArea({ tracks }: RingOrder, linkArea: Paths64, area: Paths64, passes: readonly number[], top: number, p: CutParams, out: MoveList) {
  // Rapids come down to just above wood known to be gone: before the first
  // pass that is `clear` (never below the start), then the last finished pass.
  let approach = Math.max(top, p.clear ?? top) + APPROACH;
  let above = top;
  passes.forEach((z, pass) => {
    tracks.forEach(({ pts, via, down }, i) => {
      if (via === null && !down) {
        // A new way in. The next pass only stays down to get there when that is a short step: the
        // floor on the way is cut already, so further is a rapid.
        const goTo = (to: Pt) => {
          const d = Math.hypot(to[0] - out.x, to[1] - out.y);
          const step = pass > 0 && i === 0 && (d <= 2 * p.stepover || staysDown(d, out, p));
          if (step && segmentInside(linkArea, [out.x, out.y], to)) out.cut(to[0], to[1]);
          else out.travelTo(to[0], to[1], approach);
        };
        enter(pts, above, z, p, area, goTo, out);
      } else if (down) {
        // Down onto floor cut in this pass, then across.
        out.travelTo(down[0], down[1], approach);
        out.plunge(z);
      }
      for (const [x, y] of [...(via ?? []), ...pts]) out.cut(x, y, z);
    });
    approach = Math.min(approach, z + APPROACH);
    above = z;
  });
}
