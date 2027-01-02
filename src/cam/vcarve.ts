// V-carving. A V-bit's cut gets wider the deeper it goes, so running it along
// the centre lines of an area (medial.ts), as deep as the width there needs,
// cuts the area exactly to its outline, with sharp corners.
//
// With a flat depth, wide parts stop at that depth: the bit follows the edge
// of the flat floor, and the floor is cleared by an end mill if one is given
// (the V-bit then only cleans up what the end mill couldn't reach), or by the
// V-bit alone.
//
// Deep cuts are taken in passes. Each pass runs the same lines but no deeper
// than its level, so every pass takes an even layer off both walls.

import { Clipper64, ClipType, FillRule, PolyTree64, areaPaths, type Path64, type Paths64 } from 'clipper2-ts';
import { MIN_AREA, SCALE, areaMm2, meet, minus, offset, pieces, simplifyLoops, sweptByLines } from './clip';
import { AreaMemo } from '../core/memo';
import { Outline, axisLines, medialAxis, type AxisPoint } from './medial';
import { APPROACH, MoveList, passDepths, type Move, type Pt } from './moves';
import { pocket, type CutParams } from './pocket';

export interface VBit {
  /** Included angle, degrees. */
  readonly angle: number;
  /** Widest part of the cutter, mm. */
  readonly diameter: number;
}

/** How the V-bit cuts. */
export interface VCut {
  readonly bit: VBit;
  /** Deepest single pass, mm. */
  readonly stepdown: number;
  /** All passes the same depth, instead of `stepdown` each and a smaller last one. */
  readonly evenPasses?: boolean;
  /** Distance between lines where the V-bit clears a flat floor, mm. */
  readonly stepover: number;
  /** Climb: the wall is on the bit's right as it moves (spindle turning clockwise). */
  readonly climb: boolean;
}

export interface VCarveJob {
  /** The area to carve. Its outline is where the walls meet `top`. */
  readonly region: Paths64;
  /** Height the outline is at. */
  readonly top: number;
  /** Top of the material, when some stands above `top`. The walls carry on up through it at the bit's angle. */
  readonly materialTop?: number;
  /** Deepest the carve goes below `top`, mm; null to go as deep as the shape needs. */
  readonly flatDepth: number | null;
  readonly cut: VCut;
  /** End mill that clears the flat floor first; null when the V-bit does it all. */
  readonly clearing: CutParams | null;
  /** Height rapid moves travel at. */
  readonly safe: number;
  /** The stock top: rapids stop just above it (Bill, 1-2). Left out: the highest top given. */
  readonly stockTop?: number;
  /** Rapids come no lower than this before going down at the plunge rate: wood may stand up to it. */
  readonly clearTop?: number;
}

export interface VCarveResult {
  /** The end mill's moves, to run first. Empty without one, or where it doesn't fit anywhere. */
  readonly clear: readonly Move[];
  readonly carve: readonly Move[];
  /** The floor the end mill reaches. */
  readonly milled: Paths64;
  /** Deepest the V-bit's tip goes, as a height. */
  readonly bottom: number;
}

/** Sideways distance the wall moves for each mm of depth. */
export const wallSlope = (angle: number) => Math.tan((angle * Math.PI) / 360);

export function checkVCut(c: VCut): string | null {
  if (!(c.bit.angle > 0 && c.bit.angle < 180)) return 'V-bit angle must be between 0° and 180°';
  if (!(c.bit.diameter > 0)) return 'V-bit diameter must be more than zero';
  if (!(c.stepdown > 0)) return 'Pass depth must be more than zero';
  if (!(c.stepover > 0)) return 'Stepover must be more than zero';
  return null;
}

/** V-carve an area. Returns why it can't, as text. */
export function vcarve(job: VCarveJob): VCarveResult | string {
  const bad = checkVCut(job.cut);
  if (bad) return bad;
  if (job.flatDepth !== null && !(job.flatDepth > 0)) return 'Flat depth must be more than zero';
  if (areaMm2(job.region) < MIN_AREA) return 'Nothing to carve';
  const rMax = job.flatDepth === null ? Infinity : job.flatDepth * wallSlope(job.cut.bit.angle);
  const floor = Number.isFinite(rMax) ? offset(job.region, -rMax) : [];
  return carveAlong(job, pieces(job.region).map((region) => ({ region, floor: floor.length ? meet(floor, region) : [] })), rMax);
}

/** A part to carve: the area whose centre lines are followed, and the flat floor inside it. */
export interface CarvePart {
  readonly region: Paths64;
  readonly floor: Paths64;
  /**
   * For a floor that ends in open material rather than at a wall: how far the
   * floor goes. The region must carry on past it by more than rMax.
   */
  readonly open?: Paths64;
}

interface Tip {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A line for the tip to follow at full depth. */
interface TipLine {
  readonly pts: readonly Tip[];
  readonly oneWay: boolean;
}

/** Most a straight move may stray from the line it stands for, mm. */
const SMOOTH = 0.002;
/** Tallest ridge the V-bit leaves where it finishes a floor an end mill cleared, mm. */
const RIDGE = 0.1;
/** Longest move between lines that stays down, mm. Anything longer is a lift and a rapid, which is as quick and cuts nothing. */
const MAX_STAY = 8;

/**
 * Centre lines already worked out, by part. They are most of the work of a
 * V-carve, and moving one shape of a drawing leaves the others' as they were.
 */
const centres = new AreaMemo(1_500_000);

function centreOf(region: Paths64, rMax: number): { readonly outline: Outline; readonly centre: readonly (readonly AxisPoint[])[] } {
  return centres.ask(
    `centre ${rMax}`,
    [region],
    () => {
      const outline = new Outline(region);
      return { outline, centre: axisLines(medialAxis(region, { rMax }, outline)) };
    },
    // The outline keeps about three things for each corner of the area.
    (r) => 3 * r.outline.segs.length + r.centre.reduce((n, l) => n + l.length, 0),
  );
}

/** The shared part of V-carves and inlay plugs. `rMax` is how far from the wall the flat floor starts. */
export function carveAlong(job: VCarveJob, parts: readonly CarvePart[], rMax: number): VCarveResult | string {
  const { top, cut, clearing } = job;
  const slope = wallSlope(cut.bit.angle);
  const materialTop = job.materialTop ?? top;
  const flat = Number.isFinite(rMax) ? top - rMax / slope : -Infinity;

  const stockTop = job.stockTop ?? Math.max(materialTop, job.clearTop ?? materialTop);
  const clear = new MoveList(job.safe, stockTop);
  const floors = parts.flatMap((p) => p.floor);
  let milled: Paths64 = [];
  if (clearing && areaMm2(floors) >= MIN_AREA) {
    const reach = offset(floors, -clearing.r);
    if (areaMm2(reach) >= MIN_AREA) {
      const err = pocket(floors, materialTop, flat, clearing, clear);
      if (err) return err;
      milled = offset(reach, clearing.r);
    }
  }

  const work = parts.map((part) => {
    const { outline, centre } = centreOf(part.region, rMax);
    const lines: TipLine[] = [];
    for (const line of centre) {
      // Around an inlay plug the area's far edge is no wall: leave out what belongs to it.
      if (part.open && line.some((p) => !insideOf(part.open!, p.x, p.y))) continue;
      lines.push({ pts: line.map((p) => ({ x: p.x, y: p.y, z: top - p.r / slope })), oneWay: false });
    }
    for (const pts of floorLines(part, cut, milled, clearing)) lines.push({ pts: pts.pts.map(([x, y]) => ({ x, y, z: flat })), oneWay: pts.oneWay });
    return { outline, lines };
  });

  let bottom = materialTop;
  for (const w of work) for (const l of w.lines) for (const p of l.pts) bottom = Math.min(bottom, p.z);
  if (bottom >= materialTop) return 'Nothing to carve';
  const wide = (materialTop - bottom) * slope * 2;
  if (wide > cut.bit.diameter + 1e-6) return job.flatDepth === null ? 'The bit is too narrow for this shape; enter a flat depth' : 'The bit is too narrow to carve this deep';

  const out = new MoveList(job.safe, stockTop);
  const levels = passDepths(materialTop, bottom, cut.stepdown, cut.evenPasses);
  for (const w of nearestFirst(work, (x) => x.lines[0]?.pts[0])) {
    /** True when the tip can move straight from a to b at height z without touching a wall. */
    const clearWay = (a: Tip, b: Tip, z: number) => {
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L > MAX_STAY) return false;
      const need = Math.max(0, (top - z) * slope) - 1e-3;
      const n = Math.max(1, Math.ceil(L / 0.25));
      for (let i = 0; i <= n; i++) {
        const [x, y] = [a.x + ((b.x - a.x) * i) / n, a.y + ((b.y - a.y) * i) / n];
        const r = w.outline.distance(x, y);
        if (r > 1e-3 ? !w.outline.inside(x, y) || r < need : need > 0) return false;
      }
      return true;
    };
    levels.forEach((level, k) => {
      const above = k === 0 ? materialTop : levels[k - 1]!;
      const runs = w.lines.flatMap((l) => atLevel(l.pts, level, above).map((pts) => runOf(smooth(pts), l.oneWay)));
      let at: Tip = { x: out.x, y: out.y, z: out.z };
      while (runs.length) {
        const { i, flip } = nearestRun(runs, at);
        const run = runs.splice(i, 1)[0]!;
        let pts = run.pts;
        if (run.loop) pts = startNear(pts, at);
        else if (flip) pts = [...pts].reverse();
        const start = pts[0]!;
        const down = !Number.isNaN(at.z) && at.z < job.safe - 1e-9;
        const over = Math.max(at.z, start.z);
        if (down && clearWay(at, start, over)) {
          out.cut(at.x, at.y, over);
          out.cut(start.x, start.y, over);
          out.cut(start.x, start.y, start.z);
        } else {
          // The pass before cut this same spot down to `above`, so the rapid goes that far.
          out.travelTo(start.x, start.y, (k === 0 ? Math.max(materialTop, job.clearTop ?? materialTop) : above) + APPROACH);
          out.plunge(start.z);
        }
        for (const p of pts.slice(1)) out.cut(p.x, p.y, p.z);
        at = pts[pts.length - 1]!;
      }
    });
    out.retract();
  }
  return { clear: clear.moves, carve: out.moves, milled, bottom };
}

function insideOf(area: Paths64, x: number, y: number): boolean {
  let c = false;
  const [px, py] = [x * SCALE, y * SCALE];
  for (const path of area)
    for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
      const [a, b] = [path[i]!, path[j]!];
      if (a.y > py !== b.y > py && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) c = !c;
    }
  return c;
}

const toPt = (p: { x: number; y: number }): Pt => [p.x / SCALE, p.y / SCALE];
const toPath = (pts: readonly Pt[]): Path64 => pts.map(([x, y]) => ({ x: Math.round(x * SCALE), y: Math.round(y * SCALE) }));

/** The parts of open lines that lie inside an area. */
function linesInside(lines: Paths64, area: Paths64): Paths64 {
  if (!lines.length || !area.length) return [];
  const c = new Clipper64();
  c.addOpenSubject(lines);
  c.addClip(area);
  const open: Paths64 = [];
  c.execute(ClipType.Intersection, FillRule.NonZero, new PolyTree64(), open);
  return open.filter((p) => p.length > 1);
}

/** The furthest left a path goes, µm. */
const left = (path: Path64) => path.reduce((m, p) => Math.min(m, p.x), Infinity);

/** What the V-bit does on a flat floor: once round its edge, then whatever the end mill left. */
function floorLines(part: CarvePart, cut: VCut, milled: Paths64, clearing: CutParams | null): { pts: Pt[]; oneWay: boolean }[] {
  const { floor, open } = part;
  if (areaMm2(floor) < MIN_AREA) return [];
  const out: { pts: Pt[]; oneWay: boolean }[] = [];
  const edges: Paths64 = [];
  for (const piece of pieces(floor))
    simplifyLoops(piece).forEach((path, i) => {
      // Climb (spindle clockwise, M3) keeps the wall on the bit's right: counter-clockwise inside the outer edge, clockwise round an island.
      const wantCcw = i > 0 ? !cut.climb : cut.climb;
      const loop = areaPaths([path]) > 0 === wantCcw ? path : [...path].reverse();
      const closed = [...loop, loop[0]!];
      // Only the outermost edge is open material; a floor inside a bay of the shape has walls all round.
      if (i > 0 || !open || left(path) > left(open.flat()) + 10) out.push({ pts: closed.map(toPt), oneWay: true });
      edges.push(closed);
    });
  let rest = floor;
  if (clearing && milled.length) {
    rest = minus(floor, offset(milled, 0.01));
    // Corners at the far edge of the waste around a plug can stay round.
    if (open) rest = meet(rest, offset(open, -clearing.r));
    rest = pieces(rest)
      .filter((p) => areaMm2(p) > 0.01)
      .flat();
  }
  if (!rest.length) return out;
  // Beside a floor the end mill left flat, ridges would show, and these spots are small.
  const stepover = rest === floor ? cut.stepover : Math.min(cut.stepover, 2 * RIDGE * wallSlope(cut.bit.angle));
  const half = stepover / 2;
  const near = rest === floor ? floor : meet(offset(rest, stepover), offset(floor, 0.002));
  const inner: Paths64 = [];
  for (let k = 1; k <= 10000; k++) {
    const ring = offset(floor, -k * stepover);
    // Rings sit inside one another: once one is clear of what is left to do, so are the rest.
    if (areaMm2(rest === floor ? ring : meet(ring, near)) < 1e-6) break;
    for (const p of simplifyLoops(ring)) inner.push([...p, p[0]!]);
  }
  // Ridges in the middle, where the next ring no longer fits, are cut along their own centre line.
  const swept = rest === floor ? sweptByLines([...edges, ...inner], half) : sweptByLines(linesInside([...edges, ...inner], near), half);
  const missed = pieces(minus(rest, swept)).filter((p) => areaMm2(p) > 1e-3);
  const kept = rest === floor ? inner : linesInside(inner, near);
  if (missed.length) {
    const around = offset(missed.flat(), half);
    const ridges = pieces(floor).filter((p) => areaMm2(meet(p, around)) > 0).flatMap((p) => axisLines(medialAxis(p, { tol: half / 2 })));
    const paths = ridges.filter((l) => l.length > 1).map((l) => toPath(l.map((p) => [p.x, p.y])));
    kept.push(...linesInside(paths, around));
    for (const l of ridges) if (l.length === 1) out.push({ pts: [[l[0]!.x, l[0]!.y]], oneWay: false });
  }
  for (const p of kept) out.push({ pts: p.map(toPt), oneWay: false });
  return out;
}

/** The stretches of a line still to cut below `above`, held no deeper than `level`. */
function atLevel(pts: readonly Tip[], level: number, above: number): Tip[][] {
  const live = (z: number) => z < above - 1e-9;
  if (pts.length === 1) return live(pts[0]!.z) ? [[{ ...pts[0]!, z: Math.max(level, pts[0]!.z) }]] : [];
  const out: Tip[][] = [];
  let run: Tip[] = [];
  const put = (p: Tip) => run.push({ x: p.x, y: p.y, z: Math.max(level, p.z) });
  const end = () => {
    if (run.length > 1) out.push(run);
    run = [];
  };
  const cross = (a: Tip, b: Tip, z: number): Tip => {
    const t = (z - a.z) / (b.z - a.z);
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z };
  };
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1]!, pts[i]!];
    if (!live(a.z) && !live(b.z)) {
      end();
      continue;
    }
    if (run.length === 0) put(live(a.z) ? a : cross(a, b, above));
    if (a.z < level - 1e-9 !== b.z < level - 1e-9 && Math.abs(a.z - level) > 1e-9 && Math.abs(b.z - level) > 1e-9) put(cross(a, b, level));
    if (live(b.z)) put(b);
    else {
      put(cross(a, b, above));
      end();
    }
  }
  end();
  return out;
}

const isLoop = (pts: readonly Tip[]) => {
  const [a, b] = [pts[0]!, pts[pts.length - 1]!];
  return pts.length > 2 && Math.hypot(a.x - b.x, a.y - b.y) < 1e-6 && Math.abs(a.z - b.z) < 1e-6;
};

/** Leave out points that a straight move passes within SMOOTH of, at the right height. */
function smooth(pts: readonly Tip[]): Tip[] {
  if (pts.length < 3) return [...pts];
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [];
  if (isLoop(pts)) {
    const mid = pts.length >> 1;
    keep[mid] = 1;
    stack.push([0, mid], [mid, pts.length - 1]);
  } else stack.push([0, pts.length - 1]);
  while (stack.length) {
    const [i, j] = stack.pop()!;
    const [a, b] = [pts[i]!, pts[j]!];
    const [dx, dy, dz] = [b.x - a.x, b.y - a.y, b.z - a.z];
    const L2 = dx * dx + dy * dy + dz * dz;
    let worst = SMOOTH;
    let at = -1;
    for (let k = i + 1; k < j; k++) {
      const p = pts[k]!;
      const t = L2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy + (p.z - a.z) * dz) / L2)) : 0;
      const d = Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t, p.z - a.z - dz * t);
      if (d > worst) {
        worst = d;
        at = k;
      }
    }
    if (at >= 0) {
      keep[at] = 1;
      stack.push([i, at], [at, j]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

const dist2 = (a: Tip, b: Tip) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;

interface CutRun {
  readonly pts: readonly Tip[];
  readonly oneWay: boolean;
  readonly loop: boolean;
  /** The box round it: smallest and largest x, then y. */
  readonly box: readonly [number, number, number, number];
}

function runOf(pts: readonly Tip[], oneWay: boolean): CutRun {
  const box: [number, number, number, number] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const { x, y } of pts) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.max(box[1], x);
    box[2] = Math.min(box[2], y);
    box[3] = Math.max(box[3], y);
  }
  return { pts, oneWay, loop: isLoop(pts), box };
}

/** The run whose nearest end is closest to where the bit is; the shallower end wins a tie. */
function nearestRun(runs: readonly CutRun[], at: Tip): { i: number; flip: boolean } {
  let best = { i: 0, flip: false };
  if (Number.isNaN(at.x)) return best;
  let bd = Infinity;
  runs.forEach(({ pts, oneWay, loop, box }, i) => {
    if (loop) {
      const dx = Math.max(box[0] - at.x, 0, at.x - box[1]);
      const dy = Math.max(box[2] - at.y, 0, at.y - box[3]);
      // None of it can be nearer than its box is.
      if (dx * dx + dy * dy > bd * (1 + 1e-9)) return;
      for (const p of pts)
        if (dist2(p, at) < bd) {
          bd = dist2(p, at);
          best = { i, flip: false };
        }
      return;
    }
    const s = dist2(pts[0]!, at);
    const e = oneWay ? Infinity : dist2(pts[pts.length - 1]!, at);
    if (Math.min(s, e) < bd) {
      bd = Math.min(s, e);
      best = { i, flip: e < s };
    }
  });
  return best;
}

/** Start a closed run at its point nearest the bit. */
function startNear(pts: readonly Tip[], at: Tip): Tip[] {
  if (Number.isNaN(at.x)) return [...pts];
  const ring = pts.slice(0, -1);
  let best = 0;
  ring.forEach((p, i) => {
    if (dist2(p, at) < dist2(ring[best]!, at)) best = i;
  });
  return [...ring.slice(best), ...ring.slice(0, best), ring[best]!];
}

/** Order things so each is the nearest to the one before. */
function nearestFirst<T>(list: readonly T[], where: (t: T) => Tip | undefined): T[] {
  const left = list.filter((t) => where(t));
  const out: T[] = [];
  let at: Tip | null = null;
  while (left.length) {
    let best = 0;
    if (at) left.forEach((t, i) => (dist2(where(t)!, at!) < dist2(where(left[best]!)!, at!) ? (best = i) : 0));
    const t = left.splice(best, 1)[0]!;
    out.push(t);
    at = where(t)!;
  }
  return out;
}
