// What each toolpath of an inlay cuts, worked out from the inlay's art. The
// pocket is cut where the art is drawn; the plug is cut from the mirror image
// in the middle of its own stock. A straight insert isn't mirrored: its walls
// are upright, so it goes in the way up it was cut.

import type { Path64, Paths64 } from 'clipper2-ts';
import type { ToolpathSpec } from '../core/camCommands';
import { activeBoard, openBoard, setupOf } from '../core/boardCommands';
import type { Vec } from '../core/geometry';
import { halfName, plugBoard, workBoard } from '../core/inlayCommands';
import type { BilldDocument, Inlay } from '../core/model';
import { SCALE, pieces, rectPaths } from './clip';
import { mirror, plugCutout, straightInlay, vPlug, type VInlay, type VInlayJob } from './inlay';
import type { Move } from './moves';
import { CLEARED, artBox, artLoops, clearing, halfRows } from './plugStock';
import { shapesRegion } from './sheets';
import { stockRect, type StockBox } from './stock';
import { turnOf, turnPaths, turnXY, type Turn } from './turn';

export interface InlayHalf {
  readonly inlay: Inlay;
  readonly part: 'pocket' | 'plug' | 'cutout' | 'insert';
  /** The area this toolpath works on, where it is cut. */
  readonly region: Paths64;
  readonly top: number;
  readonly bottom: number;
  readonly through: boolean;
  /** Openings in an insert, cut from inside. */
  readonly holes: readonly Path64[];
  /** The art as drawn. */
  readonly art: Paths64;
  /** From where the art is drawn to the plug's stock. */
  readonly shift: Vec;
  /** The V-bit angle the other half is cut with; null when it has no V-bit. */
  readonly angle: number | null;
  /** Board cleared around a plug, past its walls, mm. */
  readonly margin: number;
}

/** From the art's own middle to the middle of the plug's stock. */
function shiftOf(doc: BilldDocument, inlay: Inlay, rect: { minX: number; minY: number; maxX: number; maxY: number }): Vec {
  const art = artBox(doc, inlay)!;
  // Whole micrometres, so moved areas are exactly the areas they came from.
  const whole = (v: number) => Math.round(v * SCALE) / SCALE;
  return [whole((rect.minX + rect.maxX - art.minX - art.maxX) / 2), whole((rect.minY + rect.maxY - art.minY - art.maxY) / 2)];
}

const shifted = (p: Paths64, [dx, dy]: Vec): Paths64 => p.map((path) => path.map((q) => ({ x: q.x + Math.round(dx * SCALE), y: q.y + Math.round(dy * SCALE) })));

export const moved = (moves: readonly Move[], [dx, dy]: Vec): Move[] => moves.map((m) => ({ ...m, x: m.x + dx, y: m.y + dy }));

/** How the art is turned over, about its own middle, when its pocket is cut in the bottom of two-sided stock. */
function artTurn(doc: BilldDocument, inlay: Inlay): Turn | null {
  const board = workBoard(doc, inlay.id);
  const { stock, toolpaths } = board ? setupOf(doc, board) : { stock: null, toolpaths: [] };
  const box = artBox(doc, inlay);
  if (!stock?.twoSided || !box || !toolpaths.some((t) => t.inlay === inlay.id && t.side === 'bottom')) return null;
  return turnOf(stock.twoSided.turn, { ...box, bottom: 0, top: 0 });
}

/** The area and heights an inlay's toolpath cuts, on the stock that is open, or why it can't. */
export function inlayTarget(doc: BilldDocument, spec: ToolpathSpec, stock: StockBox): InlayHalf | string {
  const inlay = doc.inlays?.find((n) => n.id === spec.inlay);
  if (!inlay) return 'Its inlay is gone';
  const drawn = shapesRegion(doc, inlay.shapes);
  if (!drawn) return 'A shape of the inlay is gone from the sketch';
  const problem = (['pocket', 'plug'] as const).flatMap((h) => halfRows(doc, inlay.id, h)).find((r) => r.problem)?.problem;
  if (problem) return problem;
  const onPlug = activeBoard(doc)?.inlay === inlay.id;
  if (onPlug && spec.side === 'bottom') return `The ${halfName(inlay)} is cut from the top`;
  // The other half has to match the pocket as it is seen from the face it is cut in.
  const turn = onPlug ? artTurn(doc, inlay) : null;
  const art = turn ? turnPaths(drawn, turn) : drawn;
  const pocketBottom = stock.top - inlay.pocketDepth;
  const v = halfRows(doc, inlay.id, 'pocket').find((r) => r.toolpath.op === 'vcarve');
  const base = { inlay, art, holes: [], angle: v?.tool?.angle ?? null, margin: CLEARED, shift: onPlug ? shiftOf(doc, inlay, stock) : ([0, 0] as Vec) };
  if (!onPlug && pocketBottom < stock.bottom - 1e-6) return 'The pocket is deeper than the stock';
  const pocket = { ...base, part: 'pocket' as const, top: stock.top, bottom: pocketBottom, through: pocketBottom <= stock.bottom + 1e-6 };
  const cutThrough = { ...base, top: stock.top, bottom: stock.bottom, through: true };
  if (inlay.kind === 'v') {
    if (!onPlug) return { ...pocket, region: art };
    if (spec.op === 'vcarve') return { ...base, part: 'plug', region: shifted(mirror(art), base.shift), top: stock.top, bottom: pocketBottom + inlay.glueGap - inlay.sawGap, through: false };
    // Cut free inside the cleared board: what stands outside it would keep the plug from going in.
    const art0 = artBox(doc, inlay)!;
    const { room: by, millRadius, stepover } = clearing(doc, inlay);
    const [dx, dy] = base.shift;
    const open = rectPaths(art0.minX - by + dx, art0.minY - by + dy, art0.maxX + by + dx, art0.maxY + by + dy);
    return { ...cutThrough, part: 'cutout', region: plugCutout(open, millRadius, stepover) };
  }
  if (onPlug && stock.top - stock.bottom < inlay.pocketDepth - 1e-6) return 'The insert’s stock is thinner than the pocket';
  // Corners are rounded for the biggest bit used on either half, so they match.
  const radius = Math.max(0, ...(['pocket', 'plug'] as const).flatMap((h) => halfRows(doc, inlay.id, h).map((r) => (r.tool?.diameter ?? 0) / 2)));
  const s = straightInlay(art, radius, inlay.clearance);
  if (typeof s === 'string') return s;
  if (!onPlug) return { ...pocket, region: s.pocket };
  const region = shifted(s.insert, base.shift);
  const holes = pieces(region).flatMap(([, ...h]) => h.map((path) => [...path].reverse()));
  return { ...cutThrough, part: 'insert', region, holes };
}

/** The last few plugs: the plan is worked out again on every change to the document. */
const cut = new Map<string, VInlay['plug'] | string>();
const KEEP = 20;

export function plugOnce(job: VInlayJob): VInlay['plug'] | string {
  const { region, ...rest } = job;
  const key = JSON.stringify(rest) + region.map((p) => p.map((q) => `${q.x},${q.y}`).join(' ')).join('|');
  const r = cut.get(key) ?? vPlug(job);
  cut.delete(key);
  cut.set(key, r);
  if (cut.size > KEEP) cut.delete(cut.keys().next().value!);
  return r;
}

export interface PlugArt {
  readonly board: string;
  readonly lines: readonly (readonly Vec[])[];
}

/** The art on every plug's stock, for the canvas: shown, never picked or edited. */
export function plugArt(doc: BilldDocument): PlugArt[] {
  return (doc.inlays ?? []).flatMap((inlay) => {
    const board = plugBoard(doc, inlay.id);
    const box = artBox(doc, inlay);
    if (!board || !box) return [];
    const on = openBoard(doc, board.id);
    const rect = stockRect(on, on.stock!);
    if (typeof rect === 'string') return [];
    const [dx, dy] = shiftOf(doc, inlay, rect);
    const sum = box.minX + box.maxX;
    const turn = artTurn(doc, inlay);
    const lines = artLoops(doc, inlay)!.map(({ polygon }) => {
      const at = polygon.map(([px, py]): Vec => {
        const { x, y } = turn ? turnXY({ x: px, y: py }, turn) : { x: px, y: py };
        return [(inlay.kind === 'v' ? sum - x : x) + dx, y + dy];
      });
      return [...at, at[0]!];
    });
    return [{ board: board.id, lines }];
  });
}
