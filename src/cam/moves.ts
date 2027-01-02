// Tool moves, as the toolpath generators make them and the G-code writer reads
// them. Model coordinates in mm; the writer moves them to the machine's zero.

/** `ramp`: cutting while sloping down into the material. */
export type MoveKind = 'rapid' | 'cut' | 'plunge' | 'ramp';

export interface Move {
  readonly kind: MoveKind;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Which stage of its toolpath it belongs to: absent while roughing, then 1, 2 … for each finish that relies on the wood before it being gone. */
  readonly stage?: number;
  /** Its own feed rate, mm/min, when it differs from the toolpath's (side finishing). */
  readonly feed?: number;
}

export type Pt = readonly [number, number];

/** How far above the top of the material a rapid move comes down to before plunging, mm. */
export const APPROACH = 1;

/**
 * Heights of each pass from top down to bottom, none deeper than `stepdown`.
 * Bill (12-28): exactly `stepdown` each with a smaller last pass, or with `even` all the same depth.
 */
export function passDepths(top: number, bottom: number, stepdown: number, even = false): number[] {
  const depth = top - bottom;
  if (depth <= 1e-9) return [];
  const n = Math.max(1, Math.ceil(depth / stepdown - 1e-9));
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? bottom : top - (even ? (depth * (i + 1)) / n : stepdown * (i + 1))));
}

/** Writes moves, dropping any that go nowhere. */
export class MoveList {
  readonly moves: Move[] = [];
  x = NaN;
  y = NaN;
  z = NaN;
  /** Stage the next moves belong to (see Move). */
  stage = 0;
  /** A feed rate for the moves from here on (mm/min); unset: the toolpath's. */
  feed: number | undefined = undefined;

  /**
   * `top`: the stock top. Bill (1-2): no rapid ever goes below it, even where the
   * wood is gone. Rapids come down to just above it; the rest is fed at the
   * plunge rate. Left out, rapids stop at safe height.
   */
  constructor(
    readonly safe: number,
    readonly top: number = safe,
  ) {}

  /** Lowest a rapid comes down to. */
  get rapidFloor(): number {
    return Math.min(this.safe, this.top + APPROACH);
  }

  private push(kind: MoveKind, x: number, y: number, z: number) {
    // The same spot worked out twice can differ in the last digit, and then round to another number in the file.
    if (Math.abs(x - this.x) < 1e-7) x = this.x;
    if (Math.abs(y - this.y) < 1e-7) y = this.y;
    if (x === this.x && y === this.y && Math.abs(z - this.z) < 1e-7) return;
    // Straight down twice running is one plunge.
    const last = this.moves[this.moves.length - 1];
    if (kind === 'plunge' && last?.kind === 'plunge' && last.x === x && last.y === y && z < last.z && (last.stage ?? 0) === this.stage && last.feed === this.feed) {
      this.moves.pop();
    }
    const m: Move = this.stage ? { kind, x, y, z, stage: this.stage } : { kind, x, y, z };
    this.moves.push(this.feed !== undefined && kind !== 'rapid' ? { ...m, feed: this.feed } : m);
    this.x = x;
    this.y = y;
    this.z = z;
  }

  /** Lift to safe height, travel, and come down to `approach` ready to plunge: at rapid only to just above the stock top. */
  travelTo(x: number, y: number, approach: number) {
    if (!(this.z >= this.safe - 1e-9)) this.push('rapid', Number.isNaN(this.x) ? x : this.x, Number.isNaN(this.y) ? y : this.y, this.safe);
    this.push('rapid', x, y, this.safe);
    const to = Math.min(approach, this.safe);
    this.push('rapid', x, y, Math.max(to, this.rapidFloor));
    if (to < this.rapidFloor - 1e-9) this.push('plunge', x, y, to);
  }

  plunge(z: number) {
    this.push('plunge', this.x, this.y, z);
  }

  cut(x: number, y: number, z = this.z) {
    // Straight down is a plunge, sloping down a ramp; level or up is a cut.
    const still = Math.abs(x - this.x) < 1e-7 && Math.abs(y - this.y) < 1e-7;
    this.push(z < this.z - 1e-7 ? (still ? 'plunge' : 'ramp') : 'cut', x, y, z);
  }

  /** Slope down into the material along the path. */
  ramp(x: number, y: number, z: number) {
    this.push('ramp', x, y, z);
  }

  /** Go on with moves worked out on their own, which start and end at safe height. */
  append(o: MoveList) {
    this.retract();
    for (const m of o.moves) this.add(m);
  }

  /** One move as it is, stage and all. */
  add(m: Move) {
    this.stage = m.stage ?? 0;
    this.feed = m.feed;
    this.push(m.kind, m.x, m.y, m.z);
    this.feed = undefined;
  }

  retract() {
    if (!Number.isNaN(this.z)) this.push('rapid', this.x, this.y, this.safe);
  }
}

/** Feed along a ramp of length `len` dropping `drop`: the cutting feed, slowed so it never goes down faster than the plunge rate. */
export function rampFeed(len: number, drop: number, feed: number, plunge: number): number {
  return drop > 1e-9 ? Math.min(feed, (plunge * len) / drop) : feed;
}

/** Time a move list takes, seconds, with every rate in mm/min. */
export function moveSeconds(moves: readonly Move[], rates: { feed: number; plunge: number; rapid: number }): number {
  let min = 0;
  for (let i = 1; i < moves.length; i++) {
    const a = moves[i - 1]!;
    const b = moves[i]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    if (len === 0) continue;
    const feed = b.feed ?? rates.feed;
    min += len / (b.kind === 'cut' ? feed : b.kind === 'ramp' ? rampFeed(len, a.z - b.z, feed, rates.plunge) : rates[b.kind]);
  }
  return min * 60;
}
