// Inlays: a pocket and the plug that fills it, both worked out from one drawn
// shape so they always match.
//
// V-carved inlay. The pocket is a V-carve with a flat floor. The plug is cut
// from the mirror image, with the material around it carved away by the same
// V-bit, then turned over and pressed in. Sloped walls on both parts close on
// each other, so corners stay sharp and the seam closes as it is pressed.
//
//   how far the plug goes in = pocket depth - glue gap
//   how deep the plug is cut = that + saw gap
//
// The glue gap is the space left under the plug. The saw gap is the space left
// between the two boards, where the plug is sawn off.
//
// At the work's surface both parts have exactly the drawn outline. In the
// plug's board that outline sits as deep as the plug goes in, so the plug is
// the V-carve of everything around the shape, with its outline at that depth.
//
// Straight inlay. Pocket and insert are cut with an end mill, so corners are
// first rounded to what the bit can cut on both parts.

import type { Paths64 } from 'clipper2-ts';
import { MIN_AREA, SCALE, areaMm2, minus, offset, pieces, rectPaths } from './clip';
import type { CutParams } from './pocket';
import { carveAlong, checkVCut, vcarve, wallSlope, type VCarveResult, type VCut } from './vcarve';

export interface VInlayJob {
  /** The shape as it will look in the finished work. */
  readonly region: Paths64;
  /** Top of the work, and of the plug's board, as heights. */
  readonly top: number;
  readonly pocketDepth: number;
  /** Space left under the plug for glue, mm. */
  readonly glueGap: number;
  /** Space left between the boards, to saw the plug off, mm. */
  readonly sawGap: number;
  /** Material cleared around the plug, past its walls, mm. At least the end mill's own width is always cleared. */
  readonly margin: number;
  readonly cut: VCut;
  readonly clearing: CutParams | null;
  readonly safe: number;
}

export interface VInlay {
  readonly pocket: VCarveResult;
  readonly plug: VCarveResult & {
    /** The shape as cut: mirrored left to right about its own middle. */
    readonly region: Paths64;
    /** The board area the plug uses, mm. */
    readonly board: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
    /**
     * The cleared piece of board with the plug on it. It has to be cut free
     * along this outline (or be all there is), because the board outside it
     * still stands at full height and would land on the work.
     */
    readonly cutout: Paths64;
    /** How far it goes into the pocket, mm. */
    readonly depthIn: number;
  };
}

function bounds(p: Paths64) {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const path of p)
    for (const q of path) {
      b.minX = Math.min(b.minX, q.x / SCALE);
      b.minY = Math.min(b.minY, q.y / SCALE);
      b.maxX = Math.max(b.maxX, q.x / SCALE);
      b.maxY = Math.max(b.maxY, q.y / SCALE);
    }
  return b;
}

const grow = (b: ReturnType<typeof bounds>, by: number) => ({ minX: b.minX - by, minY: b.minY - by, maxX: b.maxX + by, maxY: b.maxY + by });

/** Flip left to right about the middle of the shape's own box. */
export function mirror(region: Paths64): Paths64 {
  const b = bounds(region);
  const sum = Math.round((b.minX + b.maxX) * SCALE);
  return region.map((path) => path.map((p) => ({ x: sum - p.x, y: p.y })).reverse());
}

/** Both halves of a V-carved inlay, or why it can't be cut. */
export function vInlay(job: VInlayJob): VInlay | string {
  const { region, top, pocketDepth, glueGap, sawGap, cut, clearing, safe } = job;
  const bad = checkVCut(cut);
  if (bad) return bad;
  if (areaMm2(region) < MIN_AREA) return 'Nothing to inlay';
  if (!(pocketDepth > 0)) return 'Pocket depth must be more than zero';
  if (!(glueGap >= 0)) return 'Glue gap can’t be less than zero';
  if (!(glueGap < pocketDepth)) return 'Glue gap must be less than the pocket depth';
  if (!(sawGap > 0)) return 'Saw gap must be more than zero';
  if (!(job.margin >= 0)) return 'Margin can’t be less than zero';

  const pocket = vcarve({ region, top, flatDepth: pocketDepth, cut, clearing, safe });
  if (typeof pocket === 'string') return `Pocket: ${pocket}`;

  const plug = vPlug(job);
  return typeof plug === 'string' ? `Plug: ${plug}` : { pocket, plug };
}

/** How much board is cleared around the art of a plug: its sloped walls, then `margin`, or what the bits need if that is more. */
export function plugReach(p: { readonly angle: number; readonly sawGap: number; readonly margin: number; readonly millRadius: number | null; readonly stepover: number }): number {
  return p.sawGap * wallSlope(p.angle) + Math.max(p.margin, p.millRadius === null ? p.stepover : p.millRadius * 2.2);
}

/**
 * The V-bit's stepover on a floor the other half comes down on. Its sharp tip
 * leaves ridges, and they must stay well below the gap left there (`room`, mm)
 * or they hold the halves apart. mm, never more than `stepover`.
 */
export const floorStep = (angle: number, stepover: number, room: number): number => Math.min(stepover, 2 * Math.max(room / 2, 0.1) * wallSlope(angle));

/**
 * The part of a plug's board to cut free: all that is cleared. An end mill
 * leaves its corners round; the V-bit alone stops one line short of its edge.
 */
export const plugCutout = (open: Paths64, millRadius: number | null, stepover: number): Paths64 => (millRadius === null ? offset(open, -stepover) : offset(offset(open, -millRadius - 0.02), millRadius));

/** The plug's half alone, at the art's own place. */
export function vPlug(job: VInlayJob): VInlay['plug'] | string {
  const { region, top, pocketDepth, glueGap, sawGap, cut, clearing, safe } = job;
  const depthIn = pocketDepth - glueGap;
  const rMax = sawGap * wallSlope(cut.bit.angle);
  const shape = mirror(region);
  const foot = offset(shape, rMax);
  const board = grow(bounds(shape), plugReach({ angle: cut.bit.angle, sawGap, margin: job.margin, millRadius: clearing?.r ?? null, stepover: cut.stepover }));
  const open = rectPaths(board.minX, board.minY, board.maxX, board.maxY);
  // Centre lines are taken from a wider area, so the board's own edge plays no part near the plug.
  const wide = grow(board, 2 * rMax + 1);
  const around = pieces(minus(rectPaths(wide.minX, wide.minY, wide.maxX, wide.maxY), shape));
  const floor = pieces(minus(open, foot));
  const parts = around.map((area, i) => {
    // The first corner of a floor piece tells which part of the surroundings it is in.
    const mine = floor.filter((f) => areaMm2(minus(f, area)) < MIN_AREA);
    return { region: area, floor: mine.flat(), ...(i === outermost(around) ? { open } : {}) };
  });
  const plug = carveAlong(
    { region: shape, top: top - depthIn, materialTop: top, flatDepth: sawGap, cut, clearing, safe },
    parts,
    rMax,
  );
  if (typeof plug === 'string') return plug;
  const cutout = plugCutout(open, clearing?.r ?? null, cut.stepover);
  return { ...plug, region: shape, board, cutout, depthIn };
}

/** Which piece is the one that surrounds everything. */
function outermost(list: readonly Paths64[]): number {
  let best = 0;
  list.forEach((p, i) => {
    if (bounds(p).minX < bounds(list[best]!).minX) best = i;
  });
  return best;
}

/** Length of all outlines, mm. */
const edgeLength = (p: Paths64) =>
  p.reduce((sum, path) => sum + path.reduce((s, a, i) => s + Math.hypot(a.x - path[(i + 1) % path.length]!.x, a.y - path[(i + 1) % path.length]!.y), 0), 0) / SCALE;

export interface StraightInlay {
  /** Outline of the pocket, cut from inside. */
  readonly pocket: Paths64;
  /** Outline of the insert, cut from outside. */
  readonly insert: Paths64;
}

/**
 * Matching outlines for an inlay cut with an end mill of radius r. `clearance`
 * is the gap left all round. Says why when the bit can't cut the shape.
 */
export function straightInlay(region: Paths64, r: number, clearance: number): StraightInlay | string {
  if (!(r > 0)) return 'Bit diameter must be more than zero';
  if (!(clearance >= 0)) return 'Clearance can’t be less than zero';
  const count = pieces(region).length;
  // Outward corners are rounded for the pocket, inward ones for the insert.
  // Doing one can undo a little of the other, so repeat until both hold.
  let shape = region;
  const settled = 0.002 * edgeLength(region);
  for (let i = 0; i < 20; i++) {
    const inside = offset(offset(shape, -r), r);
    const both = offset(offset(inside, r), -r);
    const moved = areaMm2(minus(both, shape)) + areaMm2(minus(shape, both));
    shape = both;
    if (moved < settled) break;
  }
  if (areaMm2(shape) < MIN_AREA || pieces(shape).length !== count || pieces(shape).flat().length !== pieces(region).flat().length) return 'The bit is too big for this shape';
  const insert = clearance > 0 ? offset(shape, -clearance) : shape;
  if (areaMm2(insert) < MIN_AREA) return 'The clearance is too big for this shape';
  return { pocket: shape, insert };
}
