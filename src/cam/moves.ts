// Tool moves, as the toolpath generators make them and the G-code writer reads
// them. Model coordinates in mm; the writer moves them to the machine's zero.

export type MoveKind = 'rapid' | 'cut' | 'plunge';

export interface Move {
  readonly kind: MoveKind;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export type Pt = readonly [number, number];

/** How far above the top of the material a rapid move comes down to before plunging, mm. */
export const APPROACH = 1;

/** Heights of each pass from top down to bottom, evenly spaced, none deeper than `stepdown`. */
export function passDepths(top: number, bottom: number, stepdown: number): number[] {
  const depth = top - bottom;
  if (depth <= 1e-9) return [];
  const n = Math.max(1, Math.ceil(depth / stepdown - 1e-9));
  return Array.from({ length: n }, (_, i) => (i === n - 1 ? bottom : top - (depth * (i + 1)) / n));
}

/** Writes moves, dropping any that go nowhere. */
export class MoveList {
  readonly moves: Move[] = [];
  x = NaN;
  y = NaN;
  z = NaN;

  constructor(readonly safe: number) {}

  private push(kind: MoveKind, x: number, y: number, z: number) {
    if (Math.abs(x - this.x) < 1e-7 && Math.abs(y - this.y) < 1e-7 && Math.abs(z - this.z) < 1e-7) return;
    this.moves.push({ kind, x, y, z });
    this.x = x;
    this.y = y;
    this.z = z;
  }

  /** Lift to safe height, travel, and come down to `approach` ready to plunge. */
  travelTo(x: number, y: number, approach: number) {
    if (!(this.z >= this.safe - 1e-9)) this.push('rapid', Number.isNaN(this.x) ? x : this.x, Number.isNaN(this.y) ? y : this.y, this.safe);
    this.push('rapid', x, y, this.safe);
    this.push('rapid', x, y, Math.min(approach, this.safe));
  }

  plunge(z: number) {
    this.push('plunge', this.x, this.y, z);
  }

  cut(x: number, y: number, z = this.z) {
    // Going down is a plunge (plunge rate); level or up is a cut.
    this.push(z < this.z - 1e-7 && Math.abs(x - this.x) < 1e-7 && Math.abs(y - this.y) < 1e-7 ? 'plunge' : 'cut', x, y, z);
  }

  retract() {
    if (!Number.isNaN(this.z)) this.push('rapid', this.x, this.y, this.safe);
  }
}

/** Length of a move list's cutting moves and its rapid moves, mm. */
export function moveLengths(moves: readonly Move[]): { cut: number; plunge: number; rapid: number } {
  const out = { cut: 0, plunge: 0, rapid: 0 };
  for (let i = 1; i < moves.length; i++) {
    const a = moves[i - 1]!;
    const b = moves[i]!;
    out[b.kind] += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  }
  return out;
}
