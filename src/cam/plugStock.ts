// Where an inlay's plug lies and how big its stock is. Nothing of this is
// stored: the plug's stock is the inlay's art, plus what the bits need around
// it, plus a margin, standing in a row to the right of the other stock.

import type { BilldDocument, Inlay, Stock, Tool, Toolpath } from '../core/model';
import type { Box } from '../core/geometry';
import { setupOf } from '../core/boardCommands';
import { plugBoard, workBoard } from '../core/inlayCommands';
import { resolveToolpath } from '../core/formulas';
import { variableLookup } from '../core/variables';
import { loopTable } from '../core/areas';
import { keysWithCopies } from '../core/patterns';
import type { Loop } from '../core/regions';
import { floorStep, plugReach } from './inlay';
import { BOARD_GAP, boardSpan } from './stock';

/** Board cleared around a V-carved plug, past its walls, mm. */
export const CLEARED = 3;

/** One toolpath of an inlay, with its bit. */
export interface HalfRow {
  readonly toolpath: Toolpath;
  readonly tool: Tool | null;
  readonly stepover: number;
  /** Why its equations can't be worked out here. The plug's size depends on them, so only variables will do. */
  readonly problem: string | null;
}

/** An inlay's toolpaths on one of its two boards. */
export function halfRows(doc: BilldDocument, id: string, half: 'pocket' | 'plug'): HalfRow[] {
  const board = half === 'plug' ? plugBoard(doc, id) : workBoard(doc, id);
  if (!board) return [];
  const { stock, toolpaths } = setupOf(doc, board);
  const ids = new Set(toolpaths.filter((t) => t.inlay === id).map((t) => t.id));
  return toolpaths
    .filter((t) => t.inlay === id || (t.clears !== undefined && ids.has(t.clears)))
    .map((t) => {
      const exprs = Object.fromEntries(Object.entries(t.exprs ?? {}).filter(([k]) => k === 'stepover' || k.startsWith('side.')));
      const worked = resolveToolpath({ ...doc, stock }, { ...t, exprs }, variableLookup(doc.variables));
      const problem = typeof worked === 'string' ? `${t.name}: ${worked}` : null;
      const toolpath = typeof worked === 'string' ? t : worked;
      const tool = stock.material.tools.find((t) => t.id === toolpath.toolId) ?? null;
      const stepover = toolpath.stepover ?? stock.material.cuts.find((c) => c.toolId === toolpath.toolId)?.stepover ?? tool?.start?.stepover ?? 0.4;
      return { toolpath, tool, stepover, problem };
    });
}

/** The outlines of an inlay's art, the copies patterns make of it too, or null when one is gone. */
export function artLoops(doc: BilldDocument, inlay: Pick<Inlay, 'shapes'>): Loop[] | null {
  const table = loopTable(doc);
  const loops = keysWithCopies(doc, inlay.shapes).map((k) => table.get(k));
  return loops.every((l) => l !== undefined) ? loops : null;
}

/** The box around an inlay's art as drawn, or null when a shape is gone. */
export function artBox(doc: BilldDocument, inlay: Inlay): Box | null {
  const loops = artLoops(doc, inlay);
  if (!loops) return null;
  let b: Box | null = null;
  for (const loop of loops) {
    for (const [x, y] of loop.polygon) b = b ? { minX: Math.min(b.minX, x), minY: Math.min(b.minY, y), maxX: Math.max(b.maxX, x), maxY: Math.max(b.maxY, y) } : { minX: x, minY: y, maxX: x, maxY: y };
  }
  return b;
}

/** Stock the bits use around the art, mm. */
function toolRoom(doc: BilldDocument, inlay: Inlay): number {
  const rows = halfRows(doc, inlay.id, 'plug');
  const cutout = rows.find((r) => r.toolpath.op === 'profileOutside');
  const finish = cutout?.toolpath.sideFinish;
  const around = (cutout?.tool?.diameter ?? 0) + (finish ? finish.passes * (finish.step ?? 0) : 0);
  return around + (inlay.kind === 'v' ? clearing(doc, inlay).room : 0);
}

/** How a V-carved plug's board is cleared: how far around the art, and with what. */
export function clearing(doc: BilldDocument, inlay: Inlay): { room: number; millRadius: number | null; stepover: number } {
  const rows = halfRows(doc, inlay.id, 'plug');
  const v = rows.find((r) => r.toolpath.op === 'vcarve');
  const mill = rows.find((r) => r.toolpath.clears && r.toolpath.enabled)?.tool;
  const millRadius = mill ? mill.diameter / 2 : null;
  const angle = v?.tool?.angle ?? 60;
  const stepover = floorStep(angle, (v?.stepover ?? 0.4) * (v?.tool?.diameter ?? 0), inlay.sawGap);
  return { room: plugReach({ angle, sawGap: inlay.sawGap, margin: CLEARED, millRadius, stepover }), millRadius, stepover };
}

/** The size of one plug's stock. */
function plugSize(doc: BilldDocument, inlay: Inlay, margin: number): { w: number; l: number } | null {
  const art = artBox(doc, inlay);
  if (!art) return null;
  const by = 2 * (toolRoom(doc, inlay) + margin);
  return { w: art.maxX - art.minX + by, l: art.maxY - art.minY + by };
}

/** The outline of a plug's stock from above, or why it can't be found. `stock` may still be in the making. */
export function plugRect(doc: BilldDocument, stock: Pick<Stock, 'size'>): Box | string {
  const gone = 'A shape of the inlay is gone from the sketch';
  if (stock.size.kind !== 'inlay') return gone;
  const boards = doc.boards ?? [];
  // A setup still being edited isn't in the job yet: it is the open one's.
  const mine = boards.find((b) => b.inlay && setupOf(doc, b).stock === stock) ?? boards.find((b) => b.inlay && b.setup === null);
  if (!mine) return gone;
  const spans = boards.filter((b) => !b.inlay).flatMap((b) => boardSpan(doc, b)).filter((s) => typeof s !== 'string');
  const work = workBoard(doc, mine.inlay!);
  const level = work && boardSpan(doc, work);
  const y = level && typeof level !== 'string' ? level.minY : spans[0]?.minY ?? 0;
  let x = spans.length ? Math.max(...spans.map((s) => s.maxX)) : 0;
  for (const b of boards) {
    if (!b.inlay) continue;
    const inlay = doc.inlays?.find((n) => n.id === b.inlay);
    const { size } = b === mine ? stock : setupOf(doc, b).stock;
    const s = inlay && size.kind === 'inlay' ? plugSize(doc, inlay, size.margin) : null;
    if (b === mine) return s ? { minX: x + BOARD_GAP, minY: y, maxX: x + BOARD_GAP + s.w, maxY: y + s.l } : gone;
    if (s) x += BOARD_GAP + s.w;
  }
  return gone;
}
