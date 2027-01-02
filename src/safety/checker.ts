// Runs programs over a block of wood and reports every move that could break a
// bit, hit the work, or cut what should stay. It works in the machine's own
// coordinates and knows nothing about how the toolpaths were made.
//
// The wood is a grid of heights. The bit is pressed into it at close steps
// along each move (src/cam/sim.ts works out whole moves at once instead).

import { interpret, type Dialect, type Pos } from './interpreter';

export interface Bit {
  readonly number: number;
  readonly type: 'flat' | 'ball' | 'vbit' | 'taperball';
  /** mm */
  readonly diameter: number;
  /** V-bits: included angle, degrees. */
  readonly angle?: number;
  /** Tapered ball noses: the ball's diameter, and the slope of each side, degrees. */
  readonly tip?: number;
  readonly taper?: number;
  /** What sits above the cutting edge, mm: the shank from `cutLength` up, the collet nut from `stickOut` up. */
  readonly body?: { readonly cutLength: number; readonly shank: number; readonly stickOut: number; readonly nut: number };
}

/** What the user asked for in one operation. */
export interface Asked {
  readonly name: string;
  readonly bit: Bit;
  readonly rpm: number;
  /** mm/min */
  readonly feed: number;
  readonly plunge: number;
  /** Deepest bite, mm. */
  readonly passDepth: number;
  /** Wood this thin along the bit's side isn't a bite, whatever its height, mm. */
  readonly shave?: number;
  /** How far it may go on into the table, mm. */
  readonly into?: number;
}

export interface ProgramFile {
  readonly gcode: string;
  /** The bit in the spindle when it starts. */
  readonly bit: Bit;
  /** The operations in it, in order: "( Operation 1: … )" is the first. */
  readonly operations: readonly Asked[];
  /** Where the machine's zero is on the block for this file, when the board has been slid along since the first. */
  readonly at?: { readonly x: number; readonly y: number };
}

/** The block, in machine coordinates, mm. */
export interface Block {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly bottom: number;
  readonly top: number;
}

export type Danger =
  | 'unreadable'
  | 'unknown-position'
  | 'rapid-into-wood'
  | 'rapid-below-top'
  | 'too-deep'
  | 'below-stock'
  | 'plunge-too-fast'
  | 'wrong-feed'
  | 'spindle'
  | 'wrong-bit'
  | 'shank-hit'
  | 'nut-hit';

export interface Finding {
  readonly danger: Danger;
  /** Which file (from 0) and line (from 1). */
  readonly file: number;
  readonly line: number;
  readonly operation: string;
  readonly detail: string;
}

export interface Grid {
  readonly x0: number;
  readonly y0: number;
  readonly cell: number;
  readonly nx: number;
  readonly ny: number;
  /** Top of the block. */
  readonly top: number;
  readonly h: Float64Array;
}

/** A rapid coming down must stay this far off the wood, mm. */
const RAPID_CLEAR = 0.2;
/** Rounding allowed on heights, mm: the G-code itself is rounded to 0.0001" or 0.001 mm. */
const Z_TOL = 0.01;
const RATE_TOL = 1.005;
/** Sinking on a slope: rounding tilts short pieces, so allow a little more, and this much height, mm. */
const SINK_TOL = 1.05;
const SINK_ROUNDING = 0.004;

export function makeGrid(b: Block, cell: number): Grid {
  const nx = Math.max(1, Math.round((b.maxX - b.minX) / cell));
  const ny = Math.max(1, Math.round((b.maxY - b.minY) / cell));
  return { x0: b.minX + cell / 2, y0: b.minY + cell / 2, cell, nx, ny, top: b.top, h: new Float64Array(nx * ny).fill(b.top) };
}

/** Height of the bit's surface above its tip, d mm from its centre. */
export function bitRise(bit: Bit, d: number): number {
  const r = bit.diameter / 2;
  if (bit.type === 'ball') return r - Math.sqrt(Math.max(0, r * r - d * d));
  if (bit.type === 'vbit') return d / Math.tan(((bit.angle ?? 60) * Math.PI) / 360);
  if (bit.type === 'taperball') {
    // The straight side carries on from where the ball is as steep as it.
    const [ball, side] = [bit.tip! / 2, ((90 - bit.taper!) * Math.PI) / 180];
    const turn = ball * Math.sin(side);
    return d <= turn ? ball - Math.sqrt(ball * ball - d * d) : ball - ball * Math.cos(side) + (d - turn) * Math.tan(side);
  }
  return 0;
}

/** Wood this close to the bit's edge isn't counted as a bite, mm: rounding leaves hairlines there. */
const RIM = 0.05;

/** A too-tall piece whose cells are no further apart than this, mm, is a leftover splinter, too thin to load the bit. A single cell always is. */
const SPLINTER = 0.2;

/** Cut with the bit at one spot. Returns how far wood stood above the bit's surface; `tall` gets the cells over `limit`. */
function press(g: Grid, bit: Bit, x: number, y: number, z: number, limit = Infinity, rim = RIM, tall: number[] = []): number {
  const edge = bit.diameter / 2;
  // A V-bit only touches wood where its slope is below the top of the block.
  const r = bit.type === 'vbit' ? Math.min(edge, Math.max(0, g.top - z) / bitRise(bit, 1) + g.cell) : edge;
  // Where a tapered bit is nearly upright: its straight side, and the last of the ball below it (steeper than 60°).
  const side = bit.type === 'taperball' ? 0.9 * (bit.tip! / 2) * Math.cos((bit.taper! * Math.PI) / 180) : edge;
  const { h, cell, nx, ny, x0, y0 } = g;
  const j0 = Math.max(0, Math.ceil((y - r - y0) / cell));
  const j1 = Math.min(ny - 1, Math.floor((y + r - y0) / cell));
  let deepest = -Infinity;
  for (let j = j0; j <= j1; j++) {
    const dy = y0 + j * cell - y;
    const half = Math.sqrt(Math.max(0, r * r - dy * dy));
    const i0 = Math.max(0, Math.ceil((x - half - x0) / cell));
    const i1 = Math.min(nx - 1, Math.floor((x + half - x0) / cell));
    for (let i = i0; i <= i1; i++) {
      const k = j * nx + i;
      const d = Math.hypot(x0 + i * cell - x, dy);
      const surface = z + bitRise(bit, d);
      const over = h[k]! - surface;
      if (d < edge - RIM && over > deepest) deepest = over;
      // A thin layer against that is tall but no bite.
      if (d < edge - rim && over > limit && (d < side || h[k]! - z - bitRise(bit, d + rim) > limit)) tall.push(k);
      if (over > 0) h[k] = surface;
    }
  }
  return deepest;
}

/** How far wood within r mm of a spot stands above height z. */
function standsAbove(g: Grid, x: number, y: number, r: number, z: number): number {
  if (z >= g.top || r <= 0) return -Infinity;
  let most = -Infinity;
  const [i0, i1] = [Math.max(0, Math.ceil((x - r - g.x0) / g.cell)), Math.min(g.nx - 1, Math.floor((x + r - g.x0) / g.cell))];
  const [j0, j1] = [Math.max(0, Math.ceil((y - r - g.y0) / g.cell)), Math.min(g.ny - 1, Math.floor((y + r - g.y0) / g.cell))];
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (Math.hypot(g.x0 + i * g.cell - x, g.y0 + j * g.cell - y) <= r) most = Math.max(most, g.h[j * g.nx + i]! - z);
  return most;
}

interface Bite {
  readonly line: number;
  readonly detail: string;
}

/** The first bite into a piece of too-tall wood wider than a splinter. Touching cells are one piece. */
function firstRealBite(g: Grid, bites: ReadonlyMap<number, Bite>): Bite | null {
  const todo = new Set(bites.keys());
  let first: Bite | null = null;
  for (const start of bites.keys()) {
    if (!todo.delete(start)) continue;
    const piece = [start];
    let [i0, i1, j0, j1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const k of piece) {
      const i = k % g.nx;
      const j = (k - i) / g.nx;
      i0 = Math.min(i0, i);
      i1 = Math.max(i1, i);
      j0 = Math.min(j0, j);
      j1 = Math.max(j1, j);
      for (let q = Math.max(0, j - 1); q <= Math.min(g.ny - 1, j + 1); q++)
        for (let p = Math.max(0, i - 1); p <= Math.min(g.nx - 1, i + 1); p++) if (todo.delete(q * g.nx + p)) piece.push(q * g.nx + p);
    }
    if (Math.max(i1 - i0, j1 - j0) * g.cell <= SPLINTER) continue;
    for (const k of piece) if (!first || bites.get(k)!.line < first.line) first = bites.get(k)!;
  }
  return first;
}

/** Run every file in order over one block. Repeats of the same danger in one operation are reported once. */
export function check(files: readonly ProgramFile[], block: Block, cell: number, dialect: Dialect = 'mach3'): { findings: Finding[]; grid: Grid; moves: number } {
  const grid = makeGrid(block, cell);
  const findings: Finding[] = [];
  const seen = new Set<string>();
  let moves = 0;

  files.forEach((file, fi) => {
    const program = interpret(file.gcode, dialect);
    const report = (danger: Danger, line: number, op: number, detail: string) => {
      const id = `${danger}/${fi}/${op}`;
      if (seen.has(id)) return;
      seen.add(id);
      findings.push({ danger, file: fi, line, operation: file.operations[op - 1]?.name ?? '', detail });
    };
    // Too-tall wood each operation bit into, by cell.
    const tooDeep = new Map<number, Map<number, Bite>>();
    for (const p of program.problems) report('unreadable', p.line, 0, p.text);

    const { x: ax, y: ay } = file.at ?? { x: 0, y: 0 };
    const onBlock = (p: Pos): Pos => ({ x: p.x + ax, y: p.y + ay, z: p.z });
    const motions = file.at ? program.motions.map((m) => ({ ...m, from: onBlock(m.from), to: onBlock(m.to), path: m.path.map(onBlock) })) : program.motions;
    for (const m of motions) {
      moves++;
      const op = m.operation;
      const asked = file.operations[op - 1];
      if (!asked) {
        report('unreadable', m.line, op, 'A move outside any operation');
        continue;
      }
      const at = (what: string) => `${what} at X${m.to.x.toFixed(3)} Y${m.to.y.toFixed(3)} Z${m.to.z.toFixed(3)} mm`;

      // The bit in the spindle.
      let bit = file.bit;
      if (m.tool !== null) {
        const byNumber = new Map(file.operations.filter((o) => o.bit.number === m.tool).map((o) => [JSON.stringify(o.bit), o.bit]));
        bit = byNumber.values().next().value ?? file.bit;
      }
      if (m.kind === 'feed' && JSON.stringify(bit) !== JSON.stringify(asked.bit)) report('wrong-bit', m.line, op, `Runs with a ${bit.diameter} mm ${bit.type} bit, needs ${asked.bit.diameter} mm ${asked.bit.type}`);

      // Position: straight up to a known height is the only move allowed blind.
      const sideways = m.path.some((p) => p.x !== m.from.x || p.y !== m.from.y);
      if (Number.isNaN(m.from.z)) {
        if (Number.isNaN(m.to.z)) {
          report('unknown-position', m.line, op, 'Moves sideways before Z is known');
          continue;
        }
        const still = (['x', 'y'] as const).every((k) => Object.is(m.to[k], m.from[k]));
        if (!still || m.to.z < block.top) report('unknown-position', m.line, op, at('Doesn’t lift straight up first'));
        continue;
      }
      if (Number.isNaN(m.to.x) || Number.isNaN(m.to.y)) {
        if (m.to.z < block.top) report('unknown-position', m.line, op, 'Comes down before X and Y are known');
        continue;
      }
      const known = !Number.isNaN(m.from.x) && !Number.isNaN(m.from.y);
      if (!known) {
        // From wherever the bit is, at a known height.
        if (Math.min(m.from.z, m.to.z) < block.top) report('unknown-position', m.line, op, at('Travels low from an unknown spot'));
        continue;
      }

      const low = Math.min(m.from.z, m.to.z);
      if (m.kind === 'rapid') {
        // Bill (1-2): no rapid below the stock top, even where the wood is gone. Only straight up out of a cut.
        if (low < block.top - Z_TOL && (sideways || m.to.z < m.from.z)) report('rapid-below-top', m.line, op, at(sideways ? 'Rapid travel below the top of the stock' : 'Rapid down below the top of the stock'));
      } else {
        if (m.rpm <= 0) report('spindle', m.line, op, 'Cuts with the spindle off');
        else if (m.rpm !== Math.round(asked.rpm)) report('spindle', m.line, op, `Turns at ${m.rpm}, set to ${asked.rpm}`);
        if (!(m.feed > 0)) report('wrong-feed', m.line, op, 'No feed rate');
        else if (m.feed > Math.max(asked.feed, asked.plunge) * RATE_TOL) report('wrong-feed', m.line, op, `Feeds at ${m.feed.toFixed(1)}, set to ${asked.feed.toFixed(1)} mm/min`);
      }
      if (low < block.bottom - (asked.into ?? 0) - Z_TOL) report('below-stock', m.line, op, at(`${(block.bottom - low).toFixed(3)} mm below the stock`));

      // Walk it.
      let a: Pos = m.from;
      let length = 0;
      for (const b of m.path) length += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z), (a = b);
      if (m.kind === 'feed' && m.to.z < m.from.z) {
        const down = (m.feed * Math.max(0, m.from.z - m.to.z - SINK_ROUNDING)) / length;
        if (down > asked.plunge * SINK_TOL) report('plunge-too-fast', m.line, op, `Goes down at ${down.toFixed(1)}, plunge set to ${asked.plunge.toFixed(1)} mm/min`);
      }
      if (low >= block.top + RAPID_CLEAR) continue;
      a = m.from;
      for (const b of m.path) {
        // Steep moves need closer steps, or the bit leaves a cell before it is seen at its lowest there.
        const flat = Math.hypot(b.x - a.x, b.y - a.y);
        const n = Math.max(1, Math.ceil(flat / (cell / 2)), Math.ceil(Math.min(Math.abs(b.z - a.z) / 0.1, flat / 0.004)));
        for (let i = 1; i <= n; i++) {
          const t = i / n;
          const z = a.z + (b.z - a.z) * t;
          const [x, y] = [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t];
          if (bit.body) {
            const { cutLength, shank, stickOut, nut } = bit.body;
            const rubs = standsAbove(grid, x, y, shank / 2 - RIM, z + cutLength);
            if (rubs > Z_TOL) report('shank-hit', m.line, op, at(`The shank is ${rubs.toFixed(2)} mm into wood`));
            const hits = standsAbove(grid, x, y, nut / 2, z + stickOut);
            if (hits > Z_TOL) report('nut-hit', m.line, op, at(`The collet nut is ${hits.toFixed(2)} mm into wood`));
          }
          const tall: number[] = [];
          const over = press(grid, bit, x, y, z, asked.passDepth + Z_TOL, asked.shave, tall);
          if (m.kind === 'rapid') {
            // Going up out of a cut touches nothing new.
            if (over > (m.to.z < m.from.z || sideways ? -RAPID_CLEAR : Z_TOL)) report('rapid-into-wood', m.line, op, at(over > 0 ? `Rapid ${over.toFixed(2)} mm into wood` : 'Rapid almost touches the wood'));
          } else if (tall.length) {
            if (!tooDeep.has(op)) tooDeep.set(op, new Map());
            const bites = tooDeep.get(op)!;
            const bite = { line: m.line, detail: at(`Bites ${over.toFixed(2)} mm, pass depth is ${asked.passDepth.toFixed(2)} mm`) };
            for (const k of tall) if (!bites.has(k)) bites.set(k, bite);
          }
        }
        a = b;
      }
    }
    for (const [op, bites] of tooDeep) {
      const bite = firstRealBite(grid, bites);
      if (bite) report('too-deep', bite.line, op, bite.detail);
    }
  });
  return { findings, grid, moves };
}
