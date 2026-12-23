// The nester: fits parts onto as few sheets as it can, keeping a gap between
// parts and a margin along the edges.
//
// Parts keep their true outline (nothing is boxed in): each is grown by half
// the gap, and a part may go anywhere its grown outline doesn't overlap one
// already there. One pass places the parts one by one, each as close to the
// starting corner as it fits. The search then tries other orders and turns
// and keeps the best layout, until it is told to stop.
//
// Pure geometry: it knows nothing of the sketch. Lengths are mm; positions are
// measured from each sheet's front left corner.

import { EndType, FillRule, JoinType, difference, getBoundsPaths, inflatePaths, intersect, ramerDouglasPeuckerPaths, union, xor, type Paths64 } from 'clipper2-ts';
import type { Vec } from '../core/geometry';
import { SCALE } from '../core/solid';
import { areaOf, convexDiff, convexPieces } from './convex';

export interface NestPart {
  /** Its outline: one closed polygon, or several that move as one. */
  readonly outline: readonly (readonly Vec[])[];
  readonly qty: number;
}

export interface NestInput {
  readonly parts: readonly NestPart[];
  /** Parts that stay where they are; the rest go around them. */
  readonly fixed: readonly { readonly sheet: number; readonly outline: readonly (readonly Vec[])[] }[];
  readonly width: number;
  readonly length: number;
  /** Least distance between parts, mm. */
  readonly gap: number;
  /** Least distance from a part to the sheet's edge, mm. */
  readonly edge: number;
  /** Turns a part may be given, degrees counter-clockwise. */
  readonly angles: readonly number[];
}

export interface Placement {
  /** Index into `parts`, and which of its copies. */
  readonly part: number;
  readonly copy: number;
  readonly sheet: number;
  /** Turn by `angle` degrees about the origin, then move by x, y. */
  readonly angle: number;
  readonly x: number;
  readonly y: number;
}

export interface NestResult {
  readonly placed: readonly Placement[];
  /** Copies of each part that don't fit on an empty sheet. */
  readonly unplaced: readonly { readonly part: number; readonly count: number }[];
  readonly sheets: number;
  /** Fraction of the sheets the parts cover. */
  readonly used: number;
}

export const MAX_COPIES = 500;

/** Slack for parts that exactly fill a sheet, µm. */
const SLACK = 10;
/** Outlines are thinned to about this many points; thinning only ever makes them bigger. */
const POINTS = 28;
/** How far thinning may move an outline, mm, least first. */
const THIN = [0, 0.02, 0.05, 0.1, 0.25, 0.5, 1];
/** Turns weighed for one part in one pass. */
const TURNS = 4;

const toPath = (poly: readonly Vec[]) => poly.map(([x, y]) => ({ x: Math.round(x * SCALE), y: Math.round(y * SCALE) }));
const shift = (p: Paths64, x: number, y: number): Paths64 => p.map((path) => path.map((q) => ({ x: q.x + x, y: q.y + y })));

/** Cosine and sine, exact for quarter turns. */
export function turn(deg: number): [number, number] {
  const q = deg / 90;
  if (Number.isInteger(q)) return [[1, 0, -1, 0][((q % 4) + 4) % 4]!, [0, 1, 0, -1][((q % 4) + 4) % 4]!];
  const t = (deg * Math.PI) / 180;
  return [Math.cos(t), Math.sin(t)];
}

/** Turn whole micrometres by quarter turns, exactly. */
const quarter = (p: Paths64, q: number): Paths64 =>
  q === 0 ? p : p.map((path) => path.map(({ x, y }) => (q === 1 ? { x: -y, y: x } : q === 2 ? { x: -x, y: -y } : { x: y, y: -x })));

/** One part at one turn. */
interface Shape {
  /** The turn is `quarters` quarter turns from the shape with key `base`. */
  readonly base: string;
  readonly quarters: number;
  readonly key: string;
  readonly part: number;
  readonly angle: number;
  /** Convex pieces of the outline grown by half the gap, µm. */
  readonly convex: Paths64;
  /** Box of the true outline, µm. */
  readonly box: { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number };
}

function turned(outline: NestPart['outline'], angle: number): Paths64 {
  const [c, s] = turn(angle);
  return union(
    outline.map((poly) => {
      const p = toPath(poly.map(([x, y]) => [c * x - s * y, s * x + c * y] as const));
      return areaOf(p) < 0 ? p.reverse() : p;
    }),
    FillRule.NonZero,
  ).filter((p) => areaOf(p) > 0);
}

/** The outline grown by half the gap and thinned, never less than half a gap away. */
function grown(outline: Paths64, gap: number): Paths64 {
  let out: Paths64 = [];
  for (const tol of THIN) {
    const d = (gap / 2 + tol) * SCALE;
    // Square corners keep straight-sided parts straight-sided, so they pack exactly.
    const big = d > 0 ? inflatePaths(outline, d, JoinType.Miter, EndType.Polygon, 2) : outline;
    out = tol > 0 ? ramerDouglasPeuckerPaths(big, tol * SCALE) : big;
    // Filled in: nothing is nested inside another part's holes.
    out = union(out, FillRule.NonZero).filter((p) => areaOf(p) > 0);
    if (out.reduce((n, p) => n + p.length, 0) <= POINTS) break;
  }
  return out;
}

interface Sheet {
  readonly on: { shape: Shape; x: number; y: number }[];
  /** For each shape: where it would overlap, and how many of `on` that covers. */
  readonly blocked: Map<string, { area: Paths64; done: number }>;
  /** Shapes already found not to fit. Parts are only added, so they never will. */
  readonly full: Set<string>;
  /** How far along the sheet it is filled, µm. */
  extent: number;
}

interface Item {
  readonly part: number;
  readonly copy: number;
}

interface Pass {
  readonly placed: Placement[];
  readonly unplaced: Map<number, number>;
  readonly sheets: number;
  readonly score: number;
}

/** Small repeatable random numbers, so the same parts give the same search. */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Nester {
  private readonly shapes = new Map<string, Shape>();
  private readonly noFit = new Map<string, Paths64>();
  private readonly pairs = new Map<string, Paths64>();
  /** The turns worth trying for each part: ones that look the same are dropped. */
  private readonly angles: number[][];
  private readonly fixed: { sheet: number; shape: Shape }[];
  private readonly W: number;
  private readonly L: number;
  private readonly E: number;
  readonly items: Item[] = [];

  constructor(private readonly input: NestInput) {
    this.W = Math.round(input.width * SCALE);
    this.L = Math.round(input.length * SCALE);
    this.E = Math.round(input.edge * SCALE);
    input.parts.forEach((p, part) => {
      for (let copy = 0; copy < p.qty; copy++) this.items.push({ part, copy });
    });
    this.angles = input.parts.map((p, i) => (p.qty > 0 ? this.distinct(i) : []));
    this.fixed = input.fixed.map((f, i) => ({ sheet: f.sheet, shape: this.make(`fixed${i}`, -1 - i, 0, f.outline) }));
  }

  private make(base: string, part: number, angle: number, outline: NestPart['outline'], key = base): Shape {
    const true_ = turned(outline, angle);
    const b = getBoundsPaths(true_);
    return { key, base, quarters: 0, part, angle, convex: grown(true_, this.input.gap).flatMap(convexPieces), box: { left: b.left, right: b.right, top: b.top, bottom: b.bottom } };
  }

  private distinct(part: number): number[] {
    const seen: { angle: number; at: Paths64; area: number }[] = [];
    for (const angle of this.input.angles) {
      const p = turned(this.input.parts[part]!.outline, angle);
      const b = getBoundsPaths(p);
      const at = shift(p, -b.left, -b.top);
      const area = at.reduce((s, q) => s + areaOf(q), 0);
      const same = seen.some((o) => xor(o.at, at, FillRule.NonZero).reduce((s, q) => s + areaOf(q), 0) < 0.001 * area);
      if (!same) seen.push({ angle, at, area });
    }
    return seen.map((s) => s.angle);
  }

  private shape(part: number, angle: number): Shape {
    const key = `${part}@${angle}`;
    let s = this.shapes.get(key);
    if (s) return s;
    const quarters = Math.floor(angle / 90) % 4;
    if (quarters === 0) s = this.make(key, part, angle, this.input.parts[part]!.outline);
    else {
      const from = this.shape(part, angle % 90);
      const { left, right, top, bottom } = from.box;
      const b = getBoundsPaths(quarter([[{ x: left, y: top }, { x: right, y: bottom }]], quarters));
      s = { ...from, key, quarters, angle, convex: quarter(from.convex, quarters), box: { left: b.left, right: b.right, top: b.top, bottom: b.bottom } };
    }
    this.shapes.set(key, s);
    return s;
  }

  /**
   * Positions of b that overlap a, with a at the origin. Worked out once for
   * each pair and relative turn: the rest are the same area turned around.
   */
  private overlap(a: Shape, b: Shape): Paths64 {
    const key = `${a.key}|${b.key}`;
    let p = this.noFit.get(key);
    if (p) return p;
    const rel = (b.quarters - a.quarters + 4) % 4;
    const plain = `${a.base}|${b.base}|${rel}`;
    const other = `${b.base}|${a.base}|${(4 - rel) % 4}`;
    let flat = this.pairs.get(plain);
    if (!flat) {
      const back = this.pairs.get(other);
      // Where a overlaps b is where b overlaps a, seen from the other one.
      if (back) flat = quarter(quarter(back, rel), 2);
      else {
        const [ca, cb] = [quarter(a.convex, (4 - a.quarters) % 4), quarter(b.convex, (4 - a.quarters) % 4)];
        flat = union(ca.flatMap((x) => union(cb.map((y) => convexDiff(x, y)), FillRule.NonZero)), FillRule.NonZero);
      }
      this.pairs.set(plain, flat);
    }
    p = quarter(flat, a.quarters);
    this.noFit.set(key, p);
    return p;
  }

  /** The best place for a shape on a sheet, or null if it doesn't fit. */
  private place(sheet: Sheet, s: Shape): { x: number; y: number; cost: number; end: number } | null {
    if (sheet.full.has(s.key)) return null;
    const [x0, x1] = [this.E - s.box.left, this.W - this.E - s.box.right];
    const [y0, y1] = [this.E - s.box.top, this.L - this.E - s.box.bottom];
    if (x1 < x0 - SLACK || y1 < y0 - SLACK) return null;
    let b = sheet.blocked.get(s.key);
    if (!b) sheet.blocked.set(s.key, (b = { area: [], done: 0 }));
    if (b.done < sheet.on.length) {
      const more = sheet.on.slice(b.done).flatMap((o) => shift(this.overlap(o.shape, s), o.x, o.y));
      b.area = union([...b.area, ...more], FillRule.NonZero);
      b.done = sheet.on.length;
    }
    const [l, r, t, u] = [Math.min(x0, x1) - SLACK, Math.max(x0, x1) + SLACK, Math.min(y0, y1) - SLACK, Math.max(y0, y1) + SLACK];
    const room: Paths64 = [[{ x: l, y: t }, { x: r, y: t }, { x: r, y: u }, { x: l, y: u }]];
    const free = b.area.length ? difference(room, b.area, FillRule.NonZero) : room;
    let best: { x: number; y: number; cost: number; end: number } | null = null;
    // Fill along the sheet's longer side, so what is left over is one useful piece.
    const longX = this.W >= this.L;
    for (const path of free)
      for (const q of path) {
        const ex = q.x + s.box.right;
        const ey = q.y + s.box.bottom;
        const end = longX ? ex : ey;
        const cost = 10 * Math.max(sheet.extent, end) + end + 0.1 * (longX ? ey : ex);
        if (!best || cost < best.cost) best = { x: q.x, y: q.y, cost, end };
      }
    if (!best) sheet.full.add(s.key);
    return best;
  }

  /** Place every item in order. Null when stopped part way. */
  pass(order: readonly Item[], prefer: ReadonlyMap<Item, number>, stop: () => boolean): Pass | null {
    const sheets: Sheet[] = [];
    const add = () => sheets.push({ on: [], blocked: new Map(), full: new Set(), extent: 0 });
    for (const f of this.fixed) {
      while (sheets.length <= f.sheet) add();
      const s = sheets[f.sheet]!;
      s.on.push({ shape: f.shape, x: 0, y: 0 });
      s.extent = Math.max(s.extent, this.W >= this.L ? f.shape.box.right : f.shape.box.bottom);
    }
    const placed: Placement[] = [];
    const unplaced = new Map<number, number>();
    for (const item of order) {
      if (stop()) return null;
      if (unplaced.has(item.part)) {
        unplaced.set(item.part, unplaced.get(item.part)! + 1);
        continue;
      }
      const all = this.angles[item.part]!;
      const liked = prefer.get(item);
      const shapes = (liked === undefined ? all.filter((a) => a % 90 === 0 || all.length <= TURNS).slice(0, TURNS) : [liked]).map((a) => this.shape(item.part, a));
      // A preferred turn that doesn't fit the sheet at all falls back to the others.
      const tries = liked === undefined ? [shapes] : [shapes, all.map((a) => () => this.shape(item.part, a))];
      let done = false;
      for (const group of tries) {
        for (let k = 0; k <= sheets.length && !done; k++) {
          const fresh = k === sheets.length;
          if (fresh) add();
          let best: { shape: Shape; x: number; y: number; cost: number; end: number } | null = null;
          for (const g of group) {
            const shape = typeof g === 'function' ? g() : g;
            const at = this.place(sheets[k]!, shape);
            if (at && (!best || at.cost < best.cost)) best = { shape, ...at };
          }
          if (best) {
            const s = sheets[k]!;
            s.on.push(best);
            s.extent = Math.max(s.extent, best.end);
            placed.push({ ...item, sheet: k, angle: best.shape.angle, x: best.x / SCALE, y: best.y / SCALE });
            done = true;
          } else if (fresh) {
            // It doesn't fit even on an empty sheet.
            sheets.pop();
            break;
          }
        }
        if (done) break;
      }
      if (!done) unplaced.set(item.part, 1);
    }
    const long = Math.max(this.W, this.L);
    let missing = 0;
    for (const n of unplaced.values()) missing += n;
    const last = sheets[sheets.length - 1];
    const score = missing * 1e6 + sheets.length * 1000 + (last ? (100 * last.extent) / long : 0) + sheets.reduce((s, x) => s + x.extent / long, 0);
    return { placed, unplaced, sheets: sheets.length, score };
  }

  anglesOf(part: number): readonly number[] {
    return this.angles[part]!;
  }

  result(p: Pass): NestResult {
    const area = (o: NestPart['outline']) => turned(o, 0).reduce((s, q) => s + areaOf(q), 0);
    const each = this.input.parts.map((x) => (x.qty > 0 ? area(x.outline) : 0));
    const total = p.placed.reduce((s, q) => s + each[q.part]!, 0) + this.input.fixed.reduce((s, f) => s + area(f.outline), 0);
    return {
      placed: p.placed,
      unplaced: [...p.unplaced].map(([part, count]) => ({ part, count })),
      sheets: p.sheets,
      used: p.sheets ? total / (p.sheets * this.W * this.L) : 0,
    };
  }
}

/** Why the settings can't be nested, or null. */
export function checkInput(input: NestInput): string | null {
  const count = input.parts.reduce((s, p) => s + p.qty, 0);
  if (count === 0) return 'No parts';
  if (count > MAX_COPIES) return `At most ${MAX_COPIES} parts at once`;
  if (!(input.width > 0) || !(input.length > 0)) return 'Enter the sheet size';
  if (!(input.gap >= 0) || !(input.edge >= 0)) return 'Gap and edge can’t be less than zero';
  if (input.edge * 2 >= Math.min(input.width, input.length)) return 'The edge margin leaves no room';
  return null;
}

/**
 * Nest the parts. `onBetter` gets the first layout and every better one after
 * it. The search ends when `stop` says so or nothing better turns up.
 */
export function nest(input: NestInput, stop: () => boolean = () => false, onBetter: (r: NestResult) => void = () => undefined): NestResult {
  const bad = checkInput(input);
  if (bad) throw new Error(bad);
  const n = new Nester(input);
  const size = input.parts.map((p) => {
    const b = getBoundsPaths(turned(p.outline, 0));
    const [w, h] = [b.right - b.left, b.bottom - b.top];
    return { area: w * h, long: Math.max(w, h), short: Math.min(w, h) };
  });
  let best: Pass | null = null;
  let order: Item[] = [];
  let prefer = new Map<Item, number>();
  const take = (p: Pass | null, o: Item[], pr: Map<Item, number>): boolean => {
    if (!p || (best && p.score > best.score)) return false;
    const better = !best || p.score < best.score - 1e-9;
    best = p;
    order = o;
    prefer = pr;
    if (better) onBetter(n.result(p));
    return better;
  };
  // Big parts first, by a few measures of big.
  for (const by of ['area', 'long', 'short'] as const) {
    const o = [...n.items].sort((a, b) => size[b.part]![by] - size[a.part]![by] || a.part - b.part || a.copy - b.copy);
    // The first pass always finishes, so there is always a layout.
    take(n.pass(o, prefer, best ? stop : () => false), o, prefer);
  }
  const rnd = random(1);
  const patience = Math.min(400, 60 + 10 * n.items.length);
  for (let stale = 0; stale < patience && !stop(); stale++) {
    const o = [...order];
    const pr = new Map(prefer);
    const pick = () => Math.floor(rnd() * o.length);
    for (let k = 1 + Math.floor(rnd() * 3); k > 0; k--) {
      const item = o[pick()]!;
      const turns = n.anglesOf(item.part);
      if (turns.length > 1 && rnd() < 0.5) {
        if (rnd() < 0.25) pr.delete(item);
        else pr.set(item, turns[Math.floor(rnd() * turns.length)]!);
      } else {
        const [moved] = o.splice(pick(), 1);
        o.splice(pick(), 0, moved!);
      }
    }
    if (take(n.pass(o, pr, stop), o, pr)) stale = 0;
  }
  return n.result(best!);
}

/** A part's outline where a placement puts it, µm from its sheet's corner. */
export function placedPaths(input: NestInput, p: Placement): Paths64 {
  return shift(turned(input.parts[p.part]!.outline, p.angle), Math.round(p.x * SCALE), Math.round(p.y * SCALE));
}

/**
 * Check a layout from scratch, with the true outlines: every part on its
 * sheet and at least the gap from every other. Returns what is wrong, or null.
 */
export function checkLayout(input: NestInput, r: NestResult): string | null {
  const tol = 0.02;
  const all = [
    ...input.fixed.map((f) => ({ sheet: f.sheet, paths: turned(f.outline, 0), fixed: true })),
    ...r.placed.map((p) => ({ sheet: p.sheet, paths: placedPaths(input, p), fixed: false })),
  ].map((p) => ({ ...p, box: getBoundsPaths(p.paths) }));
  const g = (input.gap - tol) * SCALE;
  for (const [i, a] of all.entries()) {
    const e = (input.edge - tol) * SCALE;
    if (!a.fixed && (a.box.left < e || a.box.top < e || a.box.right > input.width * SCALE - e || a.box.bottom > input.length * SCALE - e)) return 'A part is off the sheet';
    const wide = g > 0 ? inflatePaths(a.paths, g, JoinType.Round, EndType.Polygon) : a.paths;
    for (const b of all.slice(i + 1)) {
      if (b.sheet !== a.sheet || (a.fixed && b.fixed)) continue;
      if (b.box.left > a.box.right + g || b.box.right < a.box.left - g || b.box.top > a.box.bottom + g || b.box.bottom < a.box.top - g) continue;
      const over = intersect(wide, b.paths, FillRule.NonZero).reduce((s, p) => s + areaOf(p), 0);
      if (over > 0.001 * SCALE * SCALE) return 'Two parts are too close';
    }
  }
  return null;
}
