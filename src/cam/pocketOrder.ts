// The order a pocket's rings are cut in, and how the bit gets from one to the next.
//
// The bit goes in once, at the ring furthest from the walls, and stays down. The next ring is
// always one beside a ring already cut, the furthest from the walls first: so it works outwards,
// and where the pocket opens into another part (the far side of an island, the other end of a
// neck) it clears that part from its edge inwards before going on out. The walls come last.
//
// Between rings the bit steps straight across, or first goes a little way back along rings already
// cut. When that way round is longer it lifts, so moves that cut nothing are rapids.

import type { Paths64 } from 'clipper2-ts';
import { SCALE, meet, minus, offset, sweptByLoops } from './clip';
import type { Pt } from './moves';
import { LoopPath } from './ramp';

export interface Ring {
  /** The closed ring, going the way it is cut when the wood is on the wall side of it. */
  readonly pts: Pt[];
  /** Steps from the walls: larger is further in. 0 is the wall itself. */
  readonly rank: number;
}

export interface Track {
  /** What it cuts, ends included. Closed when the ends are the same. */
  readonly pts: readonly Pt[];
  /** The way there over floor already cut in this pass, up to but not including the track's start. */
  readonly via: readonly Pt[] | null;
  /** Lift, and come down here, where the floor is already cut; then `via`, if any. Absent with no `via`: there is no such place. */
  readonly down?: Pt;
}

export interface OrderOptions {
  /** Tool radius, mm. */
  readonly r: number;
  readonly stepover: number;
  /** Whether a straight move stays where the bit's centre may go. */
  readonly inside: (a: Pt, b: Pt) => boolean;
  /** The wood there is, when some is already gone. */
  readonly wood?: Paths64;
}

/**
 * Further than this many tool radii over cut floor, it lifts and goes there as a rapid. Bill (12-28):
 * the machine "needs to be told when it's cutting and not cutting". That is quicker as well.
 */
const STAY_DOWN = 8;
/** The longest step straight across to the next ring, in stepovers. */
const STEP_ACROSS = 1.5;
/** Distances this close are the same, mm: moving a job must not change which of two equal ways is taken. */
const SAME = 0.02;
/** Half the width of a leftover too thin to be wood, mm. */
const HAIRLINE = 0.01;

const dist = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const clipPath = (pts: readonly Pt[]) => pts.map(([x, y]) => ({ x: Math.round(x * SCALE), y: Math.round(y * SCALE) }));

/** A spot on a ring: which one, and how far along it. */
interface Spot {
  readonly ring: number;
  readonly s: number;
}

const before = (a: readonly [number, number], b: readonly [number, number]) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

/** Smallest first; of two the same, the lower number. */
class Heap {
  private readonly items: [number, number][] = [];

  push(cost: number, id: number) {
    const h = this.items;
    let i = h.length;
    h.push([cost, id]);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (!before(h[i]!, h[up]!)) break;
      [h[up], h[i]] = [h[i]!, h[up]!];
      i = up;
    }
  }

  pop(): [number, number] | undefined {
    const h = this.items;
    const top = h[0];
    const last = h.pop();
    if (top && last && h.length) {
      h[0] = last;
      for (let i = 0; ; ) {
        let min = i;
        for (const c of [2 * i + 1, 2 * i + 2]) if (c < h.length && before(h[c]!, h[min]!)) min = c;
        if (min === i) break;
        [h[min], h[i]] = [h[i]!, h[min]!];
        i = min;
      }
    }
    return top;
  }
}

/** The rings, with spots along each and the steps between neighbouring rings. */
class RingMap {
  readonly paths: LoopPath[];
  /** Spots along the rings: number `first[ring] + i` is `i * gap[ring]` along it. */
  private readonly first: number[] = [];
  private readonly count: number[] = [];
  private readonly at: Pt[] = [];
  private readonly ringOf: number[] = [];
  /** Per spot: the nearest spot of each ring beside it. */
  private readonly steps: number[][] = [];
  readonly beside: Set<number>[];
  /** About how far apart the spots along a ring are. */
  private readonly gap: number;

  constructor(
    readonly rings: readonly Ring[],
    readonly opts: OrderOptions,
  ) {
    this.gap = Math.max(opts.stepover / 2, opts.r / 3);
    this.paths = rings.map((g) => new LoopPath(g.pts));
    this.beside = rings.map(() => new Set());
    this.paths.forEach((p, ring) => {
      const n = Math.max(4, Math.ceil(p.length / this.gap));
      this.first.push(this.at.length);
      this.count.push(n);
      for (let i = 0; i < n; i++) {
        this.at.push(p.at((i * p.length) / n));
        this.ringOf.push(ring);
      }
    });
    this.findSteps();
  }

  /** How far apart spots on two rings may be to step from one to the other. A ring two further out is never beside one. */
  private reach(a: number, b: number): number {
    const ranks = Math.abs(this.rings[a]!.rank - this.rings[b]!.rank);
    const { stepover } = this.opts;
    if (ranks === 1) return Math.hypot(1.2 * stepover, this.gap / 2);
    // Two rings side by side with no room for one between them, or an extra ring for wood the others miss.
    return ranks < 1 || !Number.isInteger(ranks) ? Math.hypot(2 * stepover, this.gap / 2) : 0;
  }

  private findSteps() {
    const { at, ringOf } = this;
    const cell = Math.hypot(2 * this.opts.stepover, this.gap / 2);
    const ROW = 2 ** 25;
    const keyOf = (p: Pt) => Math.floor(p[0] / cell) * ROW + Math.floor(p[1] / cell);
    const grid = new Map<number, number[]>();
    at.forEach((p, id) => {
      const key = keyOf(p);
      const got = grid.get(key);
      if (got) got.push(id);
      else grid.set(key, [id]);
    });
    const none: number[] = [];
    for (const [key, ids] of grid) {
      const cells = [-1, 0, 1].flatMap((i) => [-1, 0, 1].map((j) => grid.get(key + i * ROW + j) ?? none));
      for (const id of ids) {
        const own = ringOf[id]!;
        const [x, y] = at[id]!;
        const rings: number[] = [];
        const spots: number[] = [];
        const far: number[] = [];
        for (const others of cells)
          for (const o of others) {
            const ring = ringOf[o]!;
            if (ring === own) continue;
            const q = at[o]!;
            const d2 = (q[0] - x) * (q[0] - x) + (q[1] - y) * (q[1] - y);
            if (d2 > cell * cell) continue;
            // Which of two just as near mustn't hang on the order they are looked at.
            const d = Math.round(Math.sqrt(d2) / SAME) * SAME;
            const k = rings.indexOf(ring);
            if (k >= 0 ? d > far[k]! || (d === far[k]! && o > spots[k]!) : d > this.reach(own, ring)) continue;
            const slot = k >= 0 ? k : rings.length;
            rings[slot] = ring;
            spots[slot] = o;
            far[slot] = d;
          }
        this.steps[id] = spots.filter((o) => this.opts.inside(at[id]!, at[o]!)).sort((a, b) => a - b);
        for (const o of this.steps[id]!) {
          this.beside[own]!.add(ringOf[o]!);
          this.beside[ringOf[o]!]!.add(own);
        }
      }
    }
  }

  point = (spot: Spot): Pt => this.paths[spot.ring]!.at(spot.s);

  private spot(id: number): Spot {
    const ring = this.ringOf[id]!;
    return { ring, s: ((id - this.first[ring]!) * this.paths[ring]!.length) / this.count[ring]! };
  }

  /** The spots along a ring, in order. */
  spotsOf(ring: number): Spot[] {
    return Array.from({ length: this.count[ring]! }, (_, i) => this.spot(this.first[ring]! + i));
  }

  /** The place on a ring nearest a point; one of its own corners when that is all but as near. */
  nearest(ring: number, p: Pt): Spot {
    const { pts, cum } = this.paths[ring]!;
    let best = Infinity;
    let s = 0;
    let corner = 0;
    let toCorner = Infinity;
    pts.forEach((a, i) => {
      const d = dist(a, p);
      if (d < toCorner) {
        toCorner = d;
        corner = i;
      }
      const b = pts[(i + 1) % pts.length]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
      const off = Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]);
      if (off < best - 1e-6) {
        best = off;
        s = cum[i]! + Math.sqrt(l2) * t;
      }
    });
    return { ring, s: toCorner < best + 0.05 ? cum[corner]! : s };
  }

  /** The shorter way along one ring, without its start. */
  private along(ring: number, from: number, to: number): Pt[] {
    const path = this.paths[ring]!;
    const L = path.length;
    let d = (to - from) % L;
    if (d > L / 2) d -= L;
    if (d < -L / 2) d += L;
    if (Math.abs(d) < 1e-6) return [];
    const stops = d > 0 ? path.stops(from, from + d) : path.stops(from + d, from).reverse();
    return [...stops, from + d].map((s) => path.at(s));
  }

  /**
   * The shortest way over rings already cut from a spot to the first ring in `to` it comes to
   * (then `end` is where it steps off, not yet on that ring), or to one spot of a ring already cut. Null when it is too long.
   */
  route(from: Spot, to: ReadonlySet<number> | Spot, cut: readonly boolean[]): { way: Pt[]; end: Spot; ring: number } | null {
    const limit = STAY_DOWN * this.opts.r;
    const cost = new Map<number, number>();
    const came = new Map<number, number>();
    const heap = new Heap();
    const done = new Set<number>();
    const try_ = (id: number, c: number, prev: number) => {
      if (c > limit || done.has(id) || c >= (cost.get(id) ?? Infinity) - SAME) return;
      cost.set(id, c);
      came.set(id, prev);
      // Whole steps, so two ways as long as each other always come in the same order.
      heap.push(Math.round(c / SAME), id);
    };
    const wanted = 'ring' in to ? null : to;
    const goal = 'ring' in to ? to : null;
    const near = ({ ring, s }: Spot) => {
      const n = this.count[ring]!;
      const gap = this.paths[ring]!.length / n;
      const i = Math.floor(s / gap);
      return [i % n, (i + 1) % n].map((k) => this.first[ring]! + k);
    };
    const start = this.point(from);
    const goalSpots = goal ? near(goal) : [];
    for (const id of near(from)) try_(id, dist(start, this.at[id]!), -1);
    for (let top = heap.pop(); top; top = heap.pop()) {
      const [, id] = top;
      if (done.has(id)) continue;
      done.add(id);
      const c = cost.get(id)!;
      const ring = this.ringOf[id]!;
      const off = wanted && this.steps[id]!.find((o) => wanted.has(this.ringOf[o]!));
      if (off !== undefined && off !== null ? true : goalSpots.includes(id)) {
        const ids = [id];
        for (let k = came.get(id)!; k >= 0; k = came.get(k)!) ids.unshift(k);
        const way: Pt[] = [];
        let at = from;
        for (const k of [...ids.map((k) => this.spot(k)), ...(goal ? [goal] : [])]) {
          if (k.ring === at.ring) way.push(...this.along(k.ring, at.s, k.s));
          else way.push(this.point(k));
          at = k;
        }
        return { way, end: at, ring: goal ? goal.ring : this.ringOf[off!]! };
      }
      const n = this.count[ring]!;
      const i = id - this.first[ring]!;
      const gap = this.paths[ring]!.length / n;
      try_(this.first[ring]! + ((i + 1) % n), c + gap, id);
      try_(this.first[ring]! + ((i + n - 1) % n), c + gap, id);
      for (const o of this.steps[id]!) if (cut[this.ringOf[o]!]) try_(o, c + dist(this.at[id]!, this.at[o]!), id);
    }
    return null;
  }

  /** Where to come down to get onto one of the rings: the spot on a cut ring beside it that is nearest. */
  comeDown(from: Pt, to: ReadonlySet<number>, cut: readonly boolean[]): { off: Spot; ring: number } | null {
    let best: { off: Spot; ring: number } | null = null;
    let bd = Infinity;
    for (const ring of to) {
      const off = this.stepOnto(ring, from, cut);
      const d = off ? dist(from, this.point(off)) : Infinity;
      if (d < bd - SAME) {
        bd = d;
        best = { off: off!, ring };
      }
    }
    return best;
  }

  /** The spot on a cut ring beside this one, nearest a point. */
  stepOnto(ring: number, p: Pt, cut: readonly boolean[]): Spot | null {
    let best: number | null = null;
    let bd = Infinity;
    for (let i = 0; i < this.count[ring]!; i++)
      for (const o of this.steps[this.first[ring]! + i]!) {
        const d = dist(p, this.at[o]!);
        if (cut[this.ringOf[o]!] && d < bd - SAME) {
          bd = d;
          best = o;
        }
      }
    return best === null ? null : this.spot(best);
  }

  /** The part of a ring from one distance to a later one, ends included. */
  part(ring: number, from: number, to: number): Pt[] {
    const path = this.paths[ring]!;
    return [from, ...path.stops(from, to), to].map((s) => path.at(s));
  }
}

export interface RingOrder {
  readonly tracks: readonly Track[];
}

/** Rings in cutting order, with the way to each. */
export function orderRings(rings: readonly Ring[], opts: OrderOptions): RingOrder {
  if (rings.length === 0) return { tracks: [] };
  const map = new RingMap(rings, opts);
  const cut = rings.map(() => false);
  const tracks: Track[] = [];
  const todo = new Set(rings.keys());
  /** Rings not cut yet beside one that is. */
  const open = new Set<number>();
  let at: Spot | null = null;
  const bands = new Map<number, Paths64>();
  const bandOf = (ring: number) => {
    const known = bands.get(ring) ?? sweptByLoops([clipPath(rings[ring]!.pts)], opts.r);
    bands.set(ring, known);
    return known;
  };

  /**
   * The longest stretch of a ring where the rings beside it already took all the wood: from, to
   * along it. Null: it has to go all the way round. 'all': there is nothing left for it.
   */
  const airOf = (ring: number): { from: number; to: number } | 'all' | null => {
    const done = [...map.beside[ring]!].filter((o) => cut[o]);
    // The walls are always cut in one go, all the way round.
    if (rings[ring]!.rank <= 0 || done.length === 0) return null;
    let fresh = done.reduce((left, o) => minus(left, bandOf(o)), opts.wood ? meet(bandOf(ring), opts.wood) : bandOf(ring));
    fresh = offset(fresh, -HAIRLINE);
    if (fresh.length === 0) return 'all';
    const touches = offset(fresh, opts.r + HAIRLINE + 0.1);
    const spots = map.spotsOf(ring);
    const busy = spots.map((s) => within(touches, map.point(s)));
    const n = spots.length;
    let best = { i: 0, len: 0 };
    for (let i = 0; i < n; i++) {
      if (!busy[i]) continue;
      let len = 0;
      while (len < n - 1 && !busy[(i + 1 + len) % n]) len++;
      if (len > best.len) best = { i, len };
    }
    // One spot of overlap at each end.
    const gap = map.paths[ring]!.length / n;
    if ((best.len - 1) * gap <= 2 * opts.stepover) return null;
    return { from: (best.i + 1) * gap, to: (best.i + best.len) * gap };
  };

  const markCut = (ring: number) => {
    cut[ring] = true;
    todo.delete(ring);
    open.delete(ring);
    for (const o of map.beside[ring]!) if (!cut[o]) open.add(o);
  };

  while (todo.size) {
    // The furthest in of the rings beside one already cut; with none, somewhere new.
    const from = open.size ? open : todo;
    let rank = -Infinity;
    for (const i of from) rank = Math.max(rank, rings[i]!.rank);
    const next = new Set([...from].filter((i) => rings[i]!.rank === rank));
    const here = at && map.point(at);

    let ring = -1;
    let via: Pt[] | null = null;
    let down: Pt | undefined;
    /** Where the bit steps onto the ring from. */
    let off: Spot | null = at;
    if (at && here && open.size) {
      // Straight across from where it is, when a ring is right there.
      let bd = Infinity;
      for (const i of next) {
        if (!map.beside[at.ring]!.has(i)) continue;
        const to = map.point(map.nearest(i, here));
        const d = dist(here, to);
        if (d < bd - SAME && d <= STEP_ACROSS * opts.stepover && opts.inside(here, to)) {
          bd = d;
          ring = i;
        }
      }
      const way = ring >= 0 ? null : map.route(at, next, cut);
      if (ring >= 0) via = [];
      else if (way) ({ way: via, ring, end: off } = way);
      else {
        const spot = map.comeDown(here, next, cut)!;
        ({ ring, off } = spot);
        down = map.point(off);
      }
    } else {
      off = null;
      const far = (i: number) => (here ? dist(here, map.point(map.nearest(i, here))) : -map.paths[i]!.length);
      ring = [...next].reduce((a, b) => (far(b) < far(a) - SAME ? b : a));
    }

    const air = airOf(ring);
    if (air === 'all') {
      // Nothing left for it: later ways may use its floor, and the bit stays where it was.
      markCut(ring);
      continue;
    }
    const { length } = map.paths[ring]!;
    const start: Spot = map.nearest(ring, off ? map.point(off) : (here ?? rings[ring]!.pts[0]!));
    // With the wall side cut already, the wood is on its other side: turn round to keep climbing (or not).
    const beside = [...map.beside[ring]!].filter((o) => cut[o]).map((o) => rings[o]!.rank);
    const turned = rank > 0 && beside.length > 0 && beside.every((k) => k < rank);
    const part = (a: number, b: number) => {
      const pts = map.part(ring, a, b);
      return turned ? pts.reverse() : pts;
    };

    let pts = part(start.s, start.s + length);
    let end = start;
    if (air && off) {
      // Leave out the stretch with no wood: start where it ends and stop where it starts.
      const [a, b] = turned ? [air.from, air.to] : [air.to, air.from];
      const to = map.point({ ring, s: a });
      const step = map.stepOnto(ring, to, cut);
      const way = step && map.route(off, step, cut);
      const skipped = air.to - air.from;
      if (way) {
        const walk = [map.point(off), ...way.way, to].reduce((s, p, i, all) => (i ? s + dist(all[i - 1]!, p) : 0), 0);
        if (walk + length - skipped < length + dist(map.point(off), map.point(start))) {
          via = [...(via ?? []), ...way.way];
          pts = part(air.to, air.from + length);
          end = { ring, s: b % length };
        }
      } else if (step && skipped > STAY_DOWN * opts.r) {
        // Too far round to stay down for, and too much air to cut through: lift to where the wood starts.
        down = map.point(step);
        via = null;
        pts = part(air.to, air.from + length);
        end = { ring, s: b % length };
      }
    }
    markCut(ring);
    tracks.push({ pts, via: down && via?.length === 0 ? null : via, ...(down ? { down } : {}) });
    at = end;
  }

  return { tracks };
}

/** Whether a point is in an area, on its edge included. */
function within(area: Paths64, [x, y]: Pt): boolean {
  let odd = false;
  const px = x * SCALE;
  const py = y * SCALE;
  for (const path of area)
    for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
      const a = path[i]!;
      const b = path[j]!;
      if (a.y > py !== b.y > py && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) odd = !odd;
    }
  return odd;
}
