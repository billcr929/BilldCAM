// Jobs longer than the machine. One length of the board is cut, the board is
// slid along, and the next is cut. The machine's zero stays put on the table,
// so each tile's G-code is the same job seen from a zero that has moved along
// the board by one slide.
//
// The finished toolpaths are split, not the shapes: the bit ends up in exactly
// the places it would have been in, only in several goes, and nothing about
// tabs, finishes or V-carves has to be worked out again. What the split must
// get right is the wood at the seam:
//
// - A toolpath often relies on the wood before it being gone, a bit's width
//   round its own path. Up to a seam that isn't so: what lies past it is still
//   there. So each toolpath that crosses an earlier one, and each finish pass,
//   stops short of the seam of the one before by both their radii.
// - In the next tile the bit comes down at the seam where the last tile
//   already cut, so it goes down through air. In the first tile it may have to
//   go back in at the seam, into wood: there it ramps along the path.
//
// Seams go where they cross the fewest cuts, so parts that fit in one tile are
// cut in one tile.

import type { BilldDocument, Side, Tool, Tiling } from '../core/model';
import { isReliefOp } from '../core/camCommands';
import { MM_PER_INCH } from '../core/units';
import { areaMm2, meet } from './clip';
import { modelOnBoard } from './boards';
import { APPROACH, MoveList, passDepths, type Move } from './moves';
import { PIN_CLEAR, PIN_FIT, boxOf, drill, millParams, resolveCut, type CamPlan, type PlannedRow, type ResolvedCut } from './plan';
import { pocket } from './pocket';
import { camModel } from './recognize';
import type { StockBox } from './stock';
import { discs } from './turn';

export interface TileLayout {
  readonly axis: 'x' | 'y';
  /** 1 when the first tile is at the low end of the axis: the board then slides the other way, toward it. */
  readonly dir: 1 | -1;
  /** 1 when the machine reaches it all without moving the board. */
  readonly count: number;
  /** How far the board slides each time, mm. */
  readonly step: number;
  /** Where the tiles meet, on the axis, in cutting order. */
  readonly seams: readonly number[];
  readonly pins: TilePinPlan | null;
  /** How far short of a seam each toolpath stops, by stage. In the order of the plan's live rows. */
  readonly short: readonly (readonly number[])[];
}

export interface TilePinPlan {
  readonly diameter: number;
  readonly tool: Tool;
  readonly cut: ResolvedCut;
  /** Longest pin that stays below the stock top, mm. */
  readonly length: number;
  /** Pairs of holes: the first and second are drilled in the first tile, then one pair in each but the last. */
  readonly pairs: readonly (readonly { readonly x: number; readonly y: number }[])[];
}

/** Rows that end up in the G-code. */
const liveRows = (plan: CamPlan): PlannedRow[] => plan.rows.filter((r) => r.toolpath?.enabled && !r.elsewhere && !r.nothing);

/** More slides than this is a slip of the keyboard. */
const MOST_TILES = 50;
/** Kept between things that must not touch, mm. */
const SPARE = 0.1;
/** Slides are a round number, to set by tape. */
const roundTo = (units: 'in' | 'mm') => (units === 'in' ? MM_PER_INCH / 4 : 5);

const isFeed = (m: Move) => m.kind !== 'rapid';

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** The room a row's cuts take, bit and all. */
function cutBox(row: PlannedRow): Box {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const m of row.moves) {
    if (!isFeed(m)) continue;
    b.minX = Math.min(b.minX, m.x);
    b.minY = Math.min(b.minY, m.y);
    b.maxX = Math.max(b.maxX, m.x);
    b.maxY = Math.max(b.maxY, m.y);
  }
  const r = row.tool!.diameter / 2 + SPARE;
  return { minX: b.minX - r, minY: b.minY - r, maxX: b.maxX + r, maxY: b.maxY + r };
}

/** How far short of the seam each row's stages stop, so all they rely on is already gone. */
function shortOf(rows: readonly PlannedRow[]): number[][] {
  const boxes = rows.map(cutBox);
  const out: number[][] = [];
  rows.forEach((row, j) => {
    const r = row.tool!.diameter / 2;
    let first = 0;
    for (let i = 0; i < j; i++) {
      const [a, b] = [boxes[i]!, boxes[j]!];
      if (a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY) first = Math.max(first, out[i]![out[i]!.length - 1]! + rows[i]!.tool!.diameter / 2 + r + SPARE);
    }
    const stages = row.moves.reduce((n, m) => Math.max(n, m.stage ?? 0), 0);
    out.push(Array.from({ length: stages + 1 }, (_, k) => first + k * (2 * r + SPARE)));
  });
  return out;
}

/** How many cuts a seam at `at` would go through. */
function crossings(rows: readonly PlannedRow[], short: readonly (readonly number[])[], u: (m: Move) => number): (at: number) => number {
  const lo: number[] = [];
  const hi: number[] = [];
  rows.forEach((row, i) => {
    for (let k = 1; k < row.moves.length; k++) {
      const m = row.moves[k]!;
      if (!isFeed(m)) continue;
      const off = short[i]![m.stage ?? 0]!;
      const [a, b] = [u(row.moves[k - 1]!) + off, u(m) + off];
      // A cut along the seam counts too: a hair either way and it lands in the other tile.
      lo.push(Math.min(a, b) - 0.02);
      hi.push(Math.max(a, b) + 0.02);
    }
  });
  const [los, his] = [Float64Array.from(lo).sort(), Float64Array.from(hi).sort()];
  const below = (list: Float64Array, v: number) => {
    let a = 0;
    let b = list.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (list[m]! < v) a = m + 1;
      else b = m;
    }
    return a;
  };
  return (at) => below(los, at) - below(his, at);
}

/** The best spot for a seam between two others: through the fewest cuts, in the middle of the widest such gap. */
function bestSeam(count: (at: number) => number, from: number, to: number): number {
  const n = Math.min(2000, Math.max(1, Math.ceil((to - from) / 0.5)));
  const at = (i: number) => from + ((to - from) * i) / n;
  let best = { cuts: Infinity, a: 0, b: 0 };
  for (let i = 0; i <= n; ) {
    const cuts = count(at(i));
    let j = i;
    while (j < n && count(at(j + 1)) === cuts) j++;
    if (cuts < best.cuts || (cuts === best.cuts && j - i > best.b - best.a)) best = { cuts, a: i, b: j };
    i = j + 1;
  }
  return at((best.a + best.b) / 2);
}

/** The bit for the pin holes: one the job uses already if it fits, the biggest that does. */
function pinBit(doc: BilldDocument, rows: readonly PlannedRow[], diameter: number): { tool: Tool; cut: ResolvedCut } | string {
  const fits = (t: Tool | null): t is Tool => t?.type === 'flat' && t.diameter <= diameter + PIN_FIT;
  const used = rows.filter((r) => fits(r.tool) && r.cut).sort((a, b) => b.tool!.diameter - a.tool!.diameter)[0];
  if (used) return { tool: used.tool!, cut: used.cut! };
  const m = doc.stock!.material;
  const tool = m.tools.filter(fits).sort((a, b) => b.diameter - a.diameter)[0];
  if (!tool) return 'No end mill fits the pin holes';
  const r = resolveCut({ op: 'pocket', toolId: tool.id } as Parameters<typeof resolveCut>[0], m);
  return typeof r === 'string' ? `Pin holes: ${r}` : r;
}

/**
 * How the job is split, or why it can't be. Null when the board isn't slid, or
 * while the toolpaths have trouble of their own.
 */
export function layoutTiles(doc: BilldDocument, plan: CamPlan): TileLayout | string | null {
  const tiling = doc.stock?.tiling;
  const stock = plan.stock;
  if (!tiling || typeof stock === 'string') return null;
  const rows = liveRows(plan);
  // A row without its bit is still being worked out.
  if (rows.length === 0 || rows.some((r) => r.error || !r.tool)) return null;
  if (rows.some((r) => isReliefOp(r.spec.op))) return '3D carving can’t be cut in tiles';
  return layout(doc, tiling, stock, rows);
}

function layout(doc: BilldDocument, tiling: Tiling, stock: StockBox, rows: readonly PlannedRow[]): TileLayout | string {
  const { axis, reach } = tiling;
  const [low, high] = axis === 'x' ? [stock.minX, stock.maxX] : [stock.minY, stock.maxY];
  // Start at the end the zero is on.
  const dir = stock.zero[axis] <= (low + high) / 2 + 1e-6 ? 1 : -1;
  /** Along the board from the end cut first. */
  const along = (v: number) => (dir > 0 ? v - low : high - v);
  const back = (u: number) => (dir > 0 ? low + u : high - u);
  const u = (m: Move) => along(m[axis]);

  let first = Infinity;
  let last = -Infinity;
  for (const row of rows)
    for (const m of row.moves) {
      first = Math.min(first, u(m));
      last = Math.max(last, u(m));
    }
  // Spots the bit goes to on the table, in every tile.
  const zero = along(stock.zero[axis]);
  const end = doc.stock!.endAt ? [zero + dir * doc.stock!.endAt[axis]] : [];
  const pins = tiling.pins;
  const bit = pins ? pinBit(doc, rows, pins.diameter) : null;
  if (typeof bit === 'string') return bit;
  const round = pins && bit ? Math.max(0, (pins.diameter - bit.tool.diameter) / 2) : 0;
  const from = Math.min(first, zero, ...end, ...(pins ? [pins.end - round] : []));
  const to = from + reach;
  if (zero > to + 1e-6) return 'The machine can’t reach X/Y zero: put it at one end of the stock';
  if (end[0] !== undefined && end[0] > to + 1e-6) return 'The machine can’t reach the end position';
  const short = shortOf(rows);
  const whole = { axis, dir, count: 1, step: 0, seams: [], pins: null, short } as const;
  if (last <= to + 1e-6) return whole;

  // Tiles share this much, so every toolpath's seam is within reach of both.
  const shared = Math.max(...short.flat()) + 1;
  const unit = roundTo(doc.units);
  const furthest = Math.floor(Math.min(reach - shared, pins ? to - pins.end - round : Infinity) / unit + 1e-9) * unit;
  if (furthest <= 0) return 'The machine travel is too short for this job';
  const fewest = Math.ceil((last - to) / furthest - 1e-9) + 1;
  if (fewest > MOST_TILES) return 'The machine travel is too short for this job';

  let step = Math.ceil((last - to) / (fewest - 1) / unit - 1e-9) * unit;
  let count = fewest;
  let pairs: { x: number; y: number }[][] = [];
  if (pins) {
    // Try other slides until no hole is in the way of anything.
    const trouble = pinTrouble(doc, tiling, stock, rows);
    const pairsAt = (s: number, n: number) => Array.from({ length: n }, (_, k) => pinPair(tiling, stock, back(pins.end + k * s)));
    let why: string | null = null;
    search: for (count = fewest; count <= fewest + 2; count++)
      for (step = Math.ceil((last - to) / (count - 1) / unit - 1e-9) * unit; step <= furthest + 1e-9; step += unit) {
        pairs = pairsAt(step, count);
        const e = trouble(pairs.flat());
        why ??= e;
        if (e === null) {
          why = null;
          break search;
        }
      }
    if (why) return why;
  }

  const cost = crossings(rows, short, u);
  const seams: number[] = [];
  for (let k = 1; k < count; k++) {
    const lowest = Math.max(from + k * step + shared, seams.length ? seams[seams.length - 1]! + 1 : -Infinity);
    seams.push(bestSeam(cost, lowest, Math.max(lowest, to + (k - 1) * step)));
  }
  return {
    axis,
    dir,
    count,
    step,
    seams: seams.map(back),
    pins: pins && bit ? { diameter: pins.diameter, ...bit, length: pins.into + stock.top - stock.bottom, pairs } : null,
    short,
  };
}

/** The two pins across the board at one spot along it. */
function pinPair({ axis, pins }: Tiling, s: StockBox, at: number): { x: number; y: number }[] {
  const { near, far } = pins!;
  return axis === 'x' ? [{ x: at, y: s.minY + near }, { x: at, y: s.maxY - far }] : [{ x: s.minX + near, y: at }, { x: s.maxX - far, y: at }];
}

/** Says what is wrong with pins at some places, or null. */
function pinTrouble(doc: BilldDocument, tiling: Tiling, stock: StockBox, rows: readonly PlannedRow[]): (at: readonly { x: number; y: number }[]) => string | null {
  const r = tiling.pins!.diameter / 2;
  const across = tiling.axis === 'x' ? 'y' : 'x';
  const lines = pinPair(tiling, stock, 0).map((p) => p[across]);
  if (Math.abs(lines[1]! - lines[0]!) < 2 * r + 1) return () => 'The pins are too close together';
  const slabs = modelOnBoard(doc, camModel(doc)).slabs;
  // Parts cut out of picked shapes have no model.
  const parts = [...slabs.map((s) => s.paths), ...rows.filter((w) => w.spec.op === 'profileOutside' && w.region).map((w) => w.region!)] as Parameters<typeof meet>[0][];
  // Only cuts that come near the lines the pins stand on matter.
  const cuts = rows.map((row) => {
    const off = row.tool!.diameter / 2 + r + PIN_CLEAR;
    const near: (readonly [Move, Move])[] = [];
    for (let i = 1; i < row.moves.length; i++) {
      const [a, b] = [row.moves[i - 1]!, row.moves[i]!];
      if (isFeed(b) && lines.some((v) => Math.min(a[across], b[across]) < v + off && Math.max(a[across], b[across]) > v - off)) near.push([a, b]);
    }
    return { off, near };
  });
  return (at) => {
    for (const p of at) {
      if (p.x - r < stock.minX || p.x + r > stock.maxX || p.y - r < stock.minY || p.y + r > stock.maxY) return 'A pin is off the stock';
      const hole = discs([p], r);
      if (parts.some((q) => areaMm2(meet(q, hole)) > 0.01)) return 'A pin is inside the part';
      if (cuts.some(({ off, near }) => near.some(([a, b]) => distance(p, a, b) < off))) return 'The bit would hit a pin';
    }
    return null;
  };
}

/** How far a point is from a move, seen from above. */
function distance(p: { x: number; y: number }, a: Move, b: Move): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
}

/** One toolpath's share of a tile. */
export interface TileOperation {
  readonly name: string;
  readonly tool: Tool;
  readonly cut: ResolvedCut;
  readonly moves: readonly Move[];
}

export interface Tile {
  /** From 1. */
  readonly number: number;
  /** Where the machine's zero is on the board, in model coordinates. */
  readonly zero: StockBox['zero'];
  readonly operations: readonly TileOperation[];
}

/** What is cut in each tile, for a layout with more than one. */
export function cutTiles(doc: BilldDocument, plan: CamPlan, tiles: TileLayout): Tile[] {
  const stock = boxOf(plan, 'top' satisfies Side) as StockBox;
  const rows = liveRows(plan);
  const { axis, dir, step, seams } = tiles;
  return Array.from({ length: tiles.count }, (_, k) => {
    const operations: TileOperation[] = [];
    rows.forEach((row, i) => {
      // Counted the way the tiles run, so a later tile is always further on.
      const edge = (n: number) => (n < 0 ? -Infinity : n >= seams.length ? Infinity : dir * seams[n]!);
      const share = tiles.short[i]!.map((off) => [edge(k - 1) - off, edge(k) - off] as const);
      const ramp = row.spec.op === 'vcarve' || row.spec.plungeStraight ? null : { angle: row.spec.rampAngle };
      const moves = clipMoves(row.moves, (m) => dir * m[axis], share, { top: stock.top, safe: stock.safe, r: row.tool!.diameter / 2, stepdown: row.cut!.stepdown, ramp });
      if (moves.length) operations.push({ name: row.spec.name, tool: row.tool!, cut: row.cut!, moves });
    });
    const holes = pinHoles(doc, stock, tiles, k);
    if (holes) {
      // Beside a toolpath with the same bit, so it needs no bit change of its own.
      const at = operations.findIndex((o) => o.tool.id === holes.tool.id);
      operations.splice(Math.max(0, at), 0, holes);
    }
    return { number: k + 1, zero: { ...stock.zero, [axis]: stock.zero[axis] + dir * k * step }, operations };
  });
}

/** The pin holes drilled in a tile: for the slide after it, and in the first tile the ones in the table too. */
function pinHoles(doc: BilldDocument, stock: StockBox, { pins, count }: TileLayout, k: number): TileOperation | null {
  const at = pins?.pairs.slice(k === 0 ? 0 : k + 1, Math.min(count, k + 2)).flat() ?? [];
  if (!pins || at.length === 0) return null;
  const { tool, cut, diameter } = pins;
  const bottom = stock.bottom - doc.stock!.tiling!.pins!.into;
  const list = new MoveList(stock.safe, stock.top);
  for (const p of at) {
    const hole = discs([p], diameter / 2);
    if (Math.abs(diameter - tool.diameter) < PIN_FIT) drill(hole, stock.top, bottom, cut.stepdown, list);
    else {
      const failed = pocket(hole, stock.top, bottom, millParams({ direction: 'climb' }, tool, cut, stock), list);
      if (failed) throw new Error(`Pin holes: ${failed}`);
    }
  }
  return { name: 'Pin holes', tool, cut, moves: list.moves };
}

interface Point {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A stretch of cutting that stays in the tile, without a lift. */
interface Run {
  /** How the bit got to its start: by a rapid as planned, at the seam with the tile before, or at the seam with the next. */
  readonly entry: 'planned' | 'before' | 'next';
  readonly start: Point;
  readonly stage: number;
  readonly moves: Move[];
  /** It ends at the seam with the next tile. */
  leaves: boolean;
}

interface Entry {
  readonly top: number;
  readonly safe: number;
  /** Bit radius, mm. */
  readonly r: number;
  /** Pass depth, mm. */
  readonly stepdown: number;
  /** Null: straight down. */
  readonly ramp: { readonly angle?: number } | null;
}

const EPS = 1e-7;

/** The parts of a move list between two seams: past `from` and up to `to`, for each stage. */
export function clipMoves(moves: readonly Move[], u: (p: Point & { readonly kind: Move['kind'] }) => number, share: readonly (readonly [number, number])[], how: Entry): Move[] {
  const runs: Run[] = [];
  let live: Run | null = null;
  for (let i = 1; i < moves.length; i++) {
    const [a, b] = [moves[i - 1]!, moves[i]!];
    if (!isFeed(b)) {
      live = null;
      continue;
    }
    const stage = b.stage ?? 0;
    const [from, to] = share[stage]!;
    const [ua, ub] = [u(a), u(b)];
    // The stretch of a to b in the tile, as fractions of it.
    let [t0, t1] = [0, 1];
    if (Math.abs(ub - ua) < EPS) {
      if (ua <= from + EPS || ua > to + EPS) t1 = -1;
    } else {
      const [p, q] = [(from - ua) / (ub - ua), (to - ua) / (ub - ua)];
      t0 = Math.max(0, Math.min(p, q));
      t1 = Math.min(1, Math.max(p, q));
      if ((t1 - t0) * Math.abs(ub - ua) < EPS) t1 = -1;
    }
    if (t1 < t0) {
      live = null;
      continue;
    }
    const at = (t: number): Point => (t === 0 ? a : t === 1 ? b : { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });
    if (!live || t0 > 0) {
      const start = at(t0);
      const rode = t0 > 0 || isFeed(a);
      const us = ua + (ub - ua) * t0;
      live = { entry: !rode ? 'planned' : us - from < to - us ? 'before' : 'next', start, stage, moves: [], leaves: false };
      runs.push(live);
    }
    live.moves.push({ kind: b.kind, ...pick(at(t1)), ...(stage ? { stage } : {}), ...(b.feed === undefined ? {} : { feed: b.feed }) });
    if (t1 < 1 || (Math.abs(ub - to) < EPS && ub > ua)) live.leaves = true;
    if (t1 < 1) live = null;
  }
  const list = new MoveList(how.safe, how.top);
  const gone = new Gone();
  for (const run of runs) {
    list.stage = run.stage;
    // Going in at a seam runs at the feed of what it leads to.
    list.feed = run.moves[0]!.feed;
    enterRun(run, gone, how, list);
    for (const m of run.moves) list.add(m);
    if (run.entry === 'next') gone.add(run.stage, run.start);
    if (run.leaves) gone.add(run.stage, run.moves[run.moves.length - 1]!);
  }
  list.retract();
  return list.moves;
}

const pick = ({ x, y, z }: Point): Point => ({ x, y, z });

/** How deep the bit has been at places along the seam with the next tile. */
class Gone {
  private readonly at = new Map<string, number>();
  private key = (stage: number, x: number, y: number) => `${stage}/${Math.round(x / 0.02)}/${Math.round(y / 0.02)}`;

  add(stage: number, p: Point) {
    const k = this.key(stage, p.x, p.y);
    this.at.set(k, Math.min(this.at.get(k) ?? Infinity, p.z));
  }

  /** Height down to which the bit has been right there, or null. */
  down(stage: number, p: Point): number | null {
    return this.at.get(this.key(stage, p.x, p.y)) ?? null;
  }
}

/** Bring the bit to the start of a run, at its height. */
function enterRun({ entry, start, moves }: Run, gone: Gone, { top, r, ramp, stepdown }: Entry, list: MoveList) {
  const { x, y, z } = start;
  if (entry === 'planned') return list.travelTo(x, y, z);
  // The last tile cut this spot, but the board may lie a hair off: feed down all the way.
  if (entry === 'before') {
    list.travelTo(x, y, Math.max(z, top + APPROACH));
    return list.plunge(z);
  }
  const wood = Math.min(top, gone.down(list.stage, start) ?? top);
  list.travelTo(x, y, Math.max(z, wood + APPROACH));
  if (wood <= z + 1e-6) return list.plunge(z);
  if (ramp) {
    list.plunge(wood);
    if (zigzag(start, moves, wood, r, ramp.angle, list)) return list.plunge(z);
  }
  // Straight down, a pass at a time: beside an earlier groove the wood is part gone, but not all of it.
  let done = wood;
  for (const down of passDepths(wood, z, stepdown, true)) {
    list.travelTo(x, y, done + APPROACH);
    list.plunge(down);
    done = down;
  }
}

/** Most times a ramp goes there and back. Shorter runs than that are plunged. */
const MOST_TURNS = 40;

/** Slope down along the start of a run and back again, ending where it starts. False, with nothing done, when there is no room. */
function zigzag(start: Point, moves: readonly Move[], wood: number, r: number, angle: number | undefined, list: MoveList): boolean {
  const drop = wood - start.z;
  const want = angle === undefined ? 2 * Math.PI * r : drop / Math.tan((angle * Math.PI) / 180);
  // As far along as it takes, but not up over a tab.
  const pts: { x: number; y: number; s: number }[] = [{ x: start.x, y: start.y, s: 0 }];
  let z = start.z;
  for (const m of moves) {
    const last = pts[pts.length - 1]!;
    if ((m.kind !== 'cut' && m.kind !== 'ramp') || m.z > z + 1e-6 || last.s >= want / 2) break;
    pts.push({ x: m.x, y: m.y, s: last.s + Math.hypot(m.x - last.x, m.y - last.y) });
    z = m.z;
  }
  const room = pts[pts.length - 1]!.s;
  const turns = Math.ceil(want / (2 * Math.max(room, 1e-9)) - 1e-9);
  if (turns > MOST_TURNS) return false;
  const leg = want / (2 * turns);
  const spot = (s: number) => {
    const i = Math.max(1, pts.findIndex((p) => p.s >= s - 1e-9));
    const [a, b] = [pts[i - 1]!, pts[i]!];
    const t = (s - a.s) / Math.max(1e-12, b.s - a.s);
    return [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t] as const;
  };
  const inner = pts.map((p) => p.s).filter((s) => s > 1e-6 && s < leg - 1e-6);
  for (let k = 0; k < 2 * turns; k++) {
    const stops = k % 2 ? [...inner].reverse().concat(0) : [...inner, leg];
    for (const s of stops) list.ramp(...spot(s), wood - (drop * (k * leg + (k % 2 ? leg - s : s))) / want);
  }
  return true;
}
