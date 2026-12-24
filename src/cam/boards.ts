// Boards against the model: which parts stand on which board, and moving a
// board with everything on it. All boards share one model and one sketch; a
// part belongs to the board it covers most of.

import type { Paths64 } from 'clipper2-ts';
import type { BilldDocument, Board, BoardSetup, Toolpath } from '../core/model';
import { leaderOf } from '../core/camCommands';
import { isPlace } from '../core/keys';
import { changeSetups, mapSame } from '../core/setups';
import type { BoardCommand } from '../core/boardCommands';
import { activeBoard, openBoard, setupOf } from '../core/boardCommands';
import { applyCommand } from '../core/commands';
import { curvePointIds } from '../core/model';
import type { Box } from '../core/geometry';
import type { BuiltModel } from '../core/solid';
import { boundsOf, resolveCurve } from '../core/sketchQuery';
import { MIN_AREA, areaMm2, centre, meet, offset, pieces, rectPaths, unite } from './clip';
import { camModel, featureFor, recognize, type CamFeature } from './recognize';
import { modelOnSheet, piecesOn, shapesRegion } from './sheets';
import { twoSidedFeatures } from './sides';
import { BOARD_GAP, boardSpan, resolveStock, type StockBox } from './stock';
import { reliefBox } from './relief/place';
import { turnOf } from './turn';

export { BOARD_GAP };

type MoveBoard = Extract<BoardCommand, { type: 'moveBoard' }>;

export interface BoardSpan {
  readonly id: string;
  readonly box: Box;
}

/**
 * Where every board lies. One whose size can't be worked out is left out, and
 * so are inlay plugs: nothing drawn or built is theirs, and they move aside
 * for the others by themselves.
 */
export function boardSpans(doc: BilldDocument): BoardSpan[] {
  return (doc.boards ?? []).filter((b) => !b.inlay).flatMap((b) => {
    const box = boardSpan(doc, b);
    return typeof box === 'string' ? [] : [{ id: b.id, box }];
  });
}

/** The board an area lies on: the one it covers most of, or null when it is beside them all. */
export function boardUnder(spans: readonly BoardSpan[], area: Paths64): string | null {
  let best: string | null = null;
  let most = MIN_AREA;
  for (const { id, box } of spans) {
    const on = areaMm2(meet(area, rectPaths(box.minX, box.minY, box.maxX, box.maxY)));
    if (on > most) {
      most = on;
      best = id;
    }
  }
  return best;
}

function footprintOf(model: BuiltModel): Paths64 {
  let out: Paths64 = [];
  for (const s of model.slabs) out = unite(out, s.paths as Paths64);
  return out;
}

/** The model with only the parts on the open board, and their own heights: boards can differ in thickness. */
export function modelOnBoard(doc: BilldDocument, model: BuiltModel): BuiltModel {
  const open = activeBoard(doc);
  if (!open || model.slabs.length === 0) return model;
  if (open.inlay) return { ...model, slabs: [], zMin: null, zMax: null };
  const spans = boardSpans(doc);
  const mine = pieces(footprintOf(model)).filter((p) => boardUnder(spans, p) === open.id);
  // A hair wider, so rounding can't shave the parts.
  const here = mine.length ? offset(mine.flat(), 0.01) : [];
  const slabs = model.slabs.map((s) => ({ ...s, paths: here.length ? meet(s.paths as Paths64, here) : [] })).filter((s) => areaMm2(s.paths) > MIN_AREA);
  return {
    ...model,
    slabs,
    zMin: slabs.length ? Math.min(...slabs.map((s) => s.z0)) : null,
    zMax: slabs.length ? Math.max(...slabs.map((s) => s.z1)) : null,
  };
}

/** How many built parts lie on no board, so nothing would cut them. */
export function partsOffBoards(doc: BilldDocument, model: BuiltModel): number {
  if (!doc.boards) return 0;
  const spans = boardSpans(doc);
  return pieces(footprintOf(model)).filter((p) => areaMm2(p) > MIN_AREA && boardUnder(spans, p) === null).length;
}

export interface BoardBox {
  readonly board: Board;
  /** The board's own setup, whether it is open or not. */
  readonly setup: BoardSetup;
  readonly stock: StockBox | string;
}

/** Every board with its stock worked out, for the board list and the canvas. */
export function boardBoxes(doc: BilldDocument, model: BuiltModel): BoardBox[] {
  return (doc.boards ?? []).map((board) => {
    const on = openBoard(doc, board.id);
    const setup = setupOf(doc, board);
    return { board, setup, stock: resolveStock(on, modelOnBoard(on, model)) };
  });
}

/** Curves joined end to end, as one lump each. */
function lumps(doc: BilldDocument): { ids: string[]; box: Box }[] {
  const root = new Map<string, string>();
  const find = (p: string): string => {
    let r = p;
    while (root.has(r) && root.get(r) !== r) r = root.get(r)!;
    root.set(p, r);
    return r;
  };
  const curves = Object.values(doc.sketch.curves);
  for (const c of curves) {
    const [first, ...rest] = curvePointIds(c);
    for (const p of rest) root.set(find(p), find(first!));
  }
  const by = new Map<string, string[]>();
  for (const c of curves) {
    const r = find(curvePointIds(c)[0]!);
    const ids = by.get(r);
    if (ids) ids.push(c.id);
    else by.set(r, [c.id]);
  }
  return [...by.values()].map((ids) => ({ ids, box: boundsOf(ids.map((id) => resolveCurve(doc.sketch, doc.sketch.curves[id]!)))! }));
}

const within = (a: Box, b: Box) => a.minX >= b.minX - 1e-6 && a.maxX <= b.maxX + 1e-6 && a.minY >= b.minY - 1e-6 && a.maxY <= b.maxY + 1e-6;
/** How far two boxes overlap, as an area; lines count a hair wide so they can lie on a board too. */
const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX) + 0.01) * Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY) + 0.01);

/** The curves that lie on a board: whole shapes, with anything drawn inside one that overhangs. */
export function curvesOnBoard(doc: BilldDocument, id: string): string[] {
  const spans = boardSpans(doc);
  const all = lumps(doc).map((l) => {
    let on: string | null = null;
    let most = 0;
    for (const s of spans) {
      const a = overlap(l.box, s.box);
      if (a > most) [on, most] = [s.id, a];
    }
    return { ...l, on };
  });
  const mine = all.filter((l) => l.on === id);
  return [...mine, ...all.filter((l) => l.on === null && mine.some((m) => within(l.box, m.box)))].flatMap((l) => l.ids);
}

const featuresOn = (doc: BilldDocument, id: string): CamFeature[] => featuresHere(openBoard(doc, id));

/** What there is to cut on the open stock. */
function featuresHere(on: BilldDocument): CamFeature[] {
  const model = modelOnBoard(on, camModel(on));
  const stock = resolveStock(on, model);
  if (typeof stock === 'string') return [];
  const two = on.stock!.twoSided;
  if (!two) return recognize(on, model, stock);
  const { own, through } = twoSidedFeatures(on, model, stock, turnOf(two.turn, stock));
  return [...own, ...through];
}

/**
 * A job as opened from a file, with the holes that older files knew by their
 * place now known by the shape that made them, while they are still in place.
 */
export function settleHoles(doc: BilldDocument): BilldDocument {
  const old = (t: Toolpath) => !t.shapes && t.key.startsWith('hole:') && isPlace(t.key.slice(t.key.lastIndexOf(':') + 1));
  const keys = new Map<string, string>();
  const learn = (on: BilldDocument) => {
    if (!on.toolpaths.some(old)) return;
    const features = new Map(featuresHere(on).map((f) => [f.key, f]));
    const taken = new Set(on.toolpaths.map((t) => t.key));
    for (const t of on.toolpaths) {
      const f = old(t) ? featureFor(features, t.key) : undefined;
      if (!f || taken.has(f.key)) continue;
      taken.add(f.key);
      keys.set(t.id, f.key);
    }
  };
  if (doc.boards) for (const b of doc.boards) learn(openBoard(doc, b.id));
  else learn(doc);
  if (keys.size === 0) return doc;
  return changeSetups(doc, { toolpaths: (list) => mapSame(list, (t) => (keys.has(t.id) ? { ...t, key: keys.get(t.id)! } : t)) });
}

/** The 3D models that lie on a board, for moving them along with it. */
function modelsOnBoard(doc: BilldDocument, id: string): { models?: string[] } {
  const spans = boardSpans(doc);
  const models = (doc.reliefs ?? []).filter((r) => {
    const b = reliefBox(r);
    return boardUnder(spans, rectPaths(b.minX, b.minY, b.maxX, b.maxY)) === id;
  });
  return models.length ? { models: models.map((r) => r.id) } : {};
}

/**
 * The command that moves a board with everything on it, or why it can't go
 * there. While it is still being dragged, `dropped` false skips the slower checks.
 */
export function moveBoardCommand(doc: BilldDocument, id: string, dx: number, dy: number, dropped = true): MoveBoard | string {
  const cmd: MoveBoard = { type: 'moveBoard', id, dx, dy, ids: curvesOnBoard(doc, id), ...modelsOnBoard(doc, id) };
  if (!dropped) return cmd;
  const r = applyCommand(doc, cmd);
  if (!r.ok) return r.error;
  const spans = boardSpans(r.doc);
  const me = spans.find((s) => s.id === id);
  const hit = me && spans.find((s) => s !== me && boxesOverlap(s.box, me.box));
  if (hit) return `It would overlap ${r.doc.boards!.find((b) => b.id === hit.id)!.name}`;
  return followed(doc, r.doc, cmd);
}

/** A board's move, with its toolpaths' keys: some features are known by where they are. `moved` is the job after it. */
function followed(doc: BilldDocument, moved: BilldDocument, cmd: MoveBoard): MoveBoard {
  const { id, dx, dy } = cmd;
  const before = new Map(featuresOn(doc, id).map((f) => [f.key, f]));
  const after = featuresOn(moved, id);
  const board = openBoard(doc, id);
  const rekey: Record<string, string> = {};
  for (const t of board.toolpaths) {
    const f = t.shapes ? undefined : featureFor(before, t.key);
    if (!f || after.some((x) => x.key === f.key && same(f, x))) continue;
    const now = after.find((x) => same(f, x));
    if (now) rekey[t.id] = now.key;
  }
  return Object.keys(rekey).length ? { ...cmd, rekey } : cmd;

  function same(a: CamFeature, b: CamFeature): boolean {
    const [ax, ay] = centre(a.region);
    const [bx, by] = centre(b.region);
    return a.kind === b.kind && Math.abs(a.top - b.top) < 1e-3 && Math.abs(a.bottom - b.bottom) < 1e-3 && Math.hypot(ax + dx - bx, ay + dy - by) < 0.05 && Math.abs(areaMm2(a.region) - areaMm2(b.region)) < 0.05 + areaMm2(a.region) * 1e-3;
  }
}


/**
 * The moves that push the boards in the way to the right, with everything on
 * them, so the open board can take up `box`. `doc` is the job before it does:
 * afterwards the parts under it would count as its own. Curves in `skip` stay
 * where they are.
 */
export function makeRoom(doc: BilldDocument, box: Box, skip: ReadonlySet<string> = new Set()): MoveBoard[] | string {
  const open = activeBoard(doc);
  if (!open) return [];
  const taken = [box];
  const left = boardSpans(doc).filter((s) => s.id !== open.id).sort((a, b) => a.box.minX - b.box.minX);
  const pushes: { id: string; dx: number }[] = [];
  for (;;) {
    const at = left.findIndex((s) => taken.some((t) => boxesOverlap(t, s.box)));
    if (at < 0) break;
    const [s] = left.splice(at, 1);
    let dx = 0;
    const now = () => ({ ...s!.box, minX: s!.box.minX + dx, maxX: s!.box.maxX + dx });
    for (let hit; (hit = taken.find((t) => boxesOverlap(t, now()))); ) dx = hit.maxX + BOARD_GAP - s!.box.minX;
    taken.push(now());
    pushes.push({ id: s!.id, dx });
  }
  // The last one pushed goes first, so none passes over another.
  const out: MoveBoard[] = [];
  let at = doc;
  for (const { id, dx } of pushes.reverse()) {
    const cmd: MoveBoard = { type: 'moveBoard', id, dx, dy: 0, ids: curvesOnBoard(at, id).filter((c) => !skip.has(c)), ...modelsOnBoard(at, id) };
    const r = applyCommand(at, cmd);
    if (!r.ok) return r.error;
    out.push(followed(at, r.doc, cmd));
    at = r.doc;
  }
  return out;
}

/** Where the next board starts: beside the others, level with the open one. */
export function nextBoardSpot(doc: BilldDocument): { x: number; y: number } {
  const boxes = doc.boards ? boardSpans(doc).map((s) => s.box) : [];
  // Beside a plug the open one's height doesn't matter: the first stock's does.
  const at = activeBoard(doc)?.inlay ? doc.boards!.find((b) => !b.inlay)! : activeBoard(doc);
  const open = doc.stock ? boardSpan(doc, at ?? { id: '', name: '', setup: null }) : null;
  if (open && typeof open !== 'string') boxes.push(open);
  if (!boxes.length) return { x: 0, y: 0 };
  return { x: Math.max(...boxes.map((b) => b.maxX)) + BOARD_GAP, y: open && typeof open !== 'string' ? open.minY : boxes[0]!.minY };
}

/** The command that makes every sheet nested on the open board a board of its own, cutting just as before, or why it can't. */
export function splitCommand(doc: BilldDocument): BoardCommand | string {
  const { sheets } = doc;
  if (!sheets || sheets.count < 2) return 'There is only one sheet';
  if (doc.toolpaths.some((t) => t.inlay)) return 'Sheets with an inlay can’t be split';
  const whole = modelOnBoard(doc, camModel(doc));
  const boxes: StockBox[] = [];
  const parts: Extract<BoardCommand, { type: 'splitSheets' }>['sheets'][number][] = [];
  const placed = new Set<string>();
  for (let k = 0; k < sheets.count; k++) {
    const on = { ...doc, sheets: { ...sheets, active: k } };
    const stock = resolveStock(on, whole);
    if (typeof stock === 'string') return stock;
    boxes.push(stock);
    const model = modelOnSheet(on, whole, stock);
    const here = new Map(recognize(on, model, stock).map((f) => [f.key, f]));
    const onIt = doc.toolpaths.flatMap((t) => {
      if (t.carve) {
        const model = doc.reliefs?.find((r) => r.id === t.carve!.relief);
        return model && boxesOverlap(reliefBox(model), stock) ? [{ id: t.id }] : [];
      }
      if (!t.shapes) return featureFor(here, t.key) ? [{ id: t.id }] : [];
      const shapes = t.shapes.filter((s) => {
        const r = shapesRegion(doc, [s]);
        return r && piecesOn(on.sheets, stock, r).length > 0;
      });
      return shapes.length ? [{ id: t.id, shapes }] : [];
    });
    // Clearing goes where its V-carve goes, and rest machining where its pocket goes.
    const toolpaths = doc.toolpaths.flatMap((t) => onIt.filter((x) => x.id === (leaderOf(t) ?? t.id)).map((x) => (leaderOf(t) ? { id: t.id } : x)));
    for (const t of toolpaths) placed.add(t.id);
    // The sheets shared one thickness, set by the tallest part of them all.
    const tops = model.slabs.filter((s) => areaMm2(s.paths as Paths64) > MIN_AREA).map((s) => s.z1);
    const lower = tops.length > 0 && Math.max(...tops) < whole.zMax! - 1e-6;
    parts.push({ thickness: { kind: 'custom', t: stock.top - stock.bottom }, modelAt: lower ? 'bottom' : doc.stock!.modelAt, toolpaths });
  }
  // A toolpath with nothing left to cut stays in the list, on the first.
  const idle = doc.toolpaths.filter((t) => !placed.has(t.id)).map((t) => ({ id: t.id }));
  parts[0] = { ...parts[0]!, toolpaths: doc.toolpaths.flatMap((t) => [...parts[0]!.toolpaths, ...idle].filter((x) => x.id === t.id)) };
  const cmd: BoardCommand = { type: 'splitSheets', sheets: parts };
  const r = applyCommand(doc, cmd);
  if (!r.ok) return r.error;
  // Every board has to come out exactly where its sheet was, heights and zero too.
  const had = doc.boards?.length ?? 1;
  const mine = r.doc.boards!.filter((b, i) => b.setup === null || i >= had);
  const built = camModel(r.doc);
  for (const [k, b] of mine.entries()) {
    const on = openBoard(r.doc, b.id);
    const now = resolveStock(on, modelOnBoard(on, built));
    const was = boxes[k]!;
    const near = (a: number, c: number) => Math.abs(a - c) < 1e-6;
    if (typeof now === 'string') return now;
    if (!near(now.minX, was.minX) || !near(now.maxX, was.maxX) || !near(now.minY, was.minY) || !near(now.maxY, was.maxY) || !near(now.top, was.top) || !near(now.bottom, was.bottom) || !near(now.zero.x, was.zero.x) || !near(now.zero.y, was.zero.y) || !near(now.zero.z, was.zero.z))
      return `Sheet ${k + 1} can’t be split: its parts sit at another height`;
  }
  return cmd;
}

export function boxesOverlap(a: Box, b: Box): boolean {
  return Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX) > 1e-6 && Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY) > 1e-6;
}

/** The boards some closed shapes lie on; null stands for beside them all. */
export function boardsOfShapes(doc: BilldDocument, keys: readonly string[]): Set<string | null> {
  const spans = boardSpans(doc);
  return new Set(keys.flatMap((k) => pieces(shapesRegion(doc, [k]) ?? []).map((p) => boardUnder(spans, p))));
}
