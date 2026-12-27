// Commands for boards: several stock setups in one job, laid out on the canvas
// like artboards. The active board's setup is the document's own stock, sheets
// and toolpaths, so everything that works on "the stock" works on the board
// that is open. The other boards keep theirs in `doc.boards` until opened.

import { transformCurves, translate } from './editCommands';
import { withoutInlay } from './inlayCommands';
import { bitFor, checkStock, leaderOf } from './camCommands';
import { carryPatterns, loosenPatterns } from './patterns';
import { partOfEdge } from './sides';
import { pruneOrphans } from './sketchCommands';
import { rulesAfterMove } from './trim';
import type { BilldDocument, Board, BoardSetup, Material, Stock, Toolpath } from './model';

export type BoardCommand =
  /** Set up another board and open it. A job's first setup becomes a board too. */
  | { readonly type: 'addBoard'; readonly name?: string; readonly stock: Stock }
  | { readonly type: 'setActiveBoard'; readonly id: string }
  | { readonly type: 'renameBoard'; readonly id: string; readonly name: string }
  /** Take a board and its toolpaths away. What is drawn on it stays. */
  | { readonly type: 'removeBoard'; readonly id: string }
  /** Make every sheet nested on the open board a board of its own. */
  | {
      readonly type: 'splitSheets';
      /** One entry per sheet, first to last. */
      readonly sheets: readonly {
        readonly thickness: Stock['thickness'];
        readonly modelAt: Stock['modelAt'];
        /** The toolpaths that cut something on it, and for picked shapes, which ones. */
        readonly toolpaths: readonly { readonly id: string; readonly shapes?: readonly string[] }[];
      }[];
    }
  /** Move a board and the curves on it (`ids`). */
  | {
      readonly type: 'moveBoard';
      readonly id: string;
      readonly dx: number;
      readonly dy: number;
      readonly ids: readonly string[];
      /** The 3D models on it (Relief.id). */
      readonly models?: readonly string[];
      /** New feature keys, by toolpath id, for toolpaths whose feature is known by its place. */
      readonly rekey?: Readonly<Record<string, string>>;
    };

type Result = { ok: true; doc: BilldDocument } | { ok: false; error: string };

/** The setup of the board that is open. */
function openSetup(doc: BilldDocument): BoardSetup {
  return { stock: doc.stock!, ...(doc.sheets ? { sheets: doc.sheets } : {}), toolpaths: doc.toolpaths };
}

function withSetup(doc: BilldDocument, setup: BoardSetup, boards: readonly Board[]): BilldDocument {
  const { sheets: _old, ...rest } = doc;
  void _old;
  return { ...rest, stock: setup.stock, ...(setup.sheets ? { sheets: setup.sheets } : {}), toolpaths: setup.toolpaths, boards };
}

/** The board that is open, or null when the job has just the one stock. */
export function activeBoard(doc: BilldDocument): Board | null {
  return doc.boards?.find((b) => b.setup === null) ?? null;
}

/** A board's setup, open or not. */
export function setupOf(doc: BilldDocument, board: Board): BoardSetup {
  return board.setup ?? openSetup(doc);
}

/** The same job with another board open. */
export function openBoard(doc: BilldDocument, id: string): BilldDocument {
  const to = doc.boards?.find((b) => b.id === id);
  if (!to?.setup) return doc;
  const from = openSetup(doc);
  return withSetup(
    doc,
    to.setup,
    doc.boards!.map((b) => (b.id === id ? { ...b, setup: null } : b.setup === null ? { ...b, setup: from } : b)),
  );
}

/** Names that would give the same G-code file name count as the same. */
const nameKey = (name: string) => name.toLowerCase().replace(/"/g, 'in').replace(/°/g, 'deg').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** Why a board can't be called this, or null. */
export function checkBoardName(boards: readonly Board[], name: string, id?: string): string | null {
  if (!name.trim()) return 'Stock name is empty';
  if (!nameKey(name)) return 'Stock name needs a letter or number';
  return boards.some((b) => b.id !== id && nameKey(b.name) === nameKey(name)) ? `There is already stock called ${name.trim()}` : null;
}

/** The name the next board gets when none is typed. */
export function nextBoardName(doc: BilldDocument): string {
  const boards = doc.boards ?? [{ id: '', name: 'Stock 1', setup: null }];
  for (let n = boards.length + 1; ; n++) if (!checkBoardName(boards, `Stock ${n}`)) return `Stock ${n}`;
}

/** The name a new side setup gets: the part it is a side of. */
export function nextSideName(doc: BilldDocument, edge: string): string {
  const part = partOfEdge(doc, edge);
  const boards = doc.boards ?? [{ id: '', name: 'Stock 1', setup: null }];
  if (part) for (let n = 1; n < 100; n++) {
    const name = `${part} side${n > 1 ? ` ${n}` : ''}`;
    if (!checkBoardName(boards, name)) return name;
  }
  return nextBoardName(doc);
}

/** The job with one more board, open and with no toolpaths. Nothing is checked, so a setup still being typed can be shown. */
export function withNewBoard(doc: BilldDocument, stock: Stock, name: string): BilldDocument {
  let next = doc.nextId;
  const before: readonly Board[] = doc.boards ?? [{ id: `B${next++}`, name: 'Stock 1', setup: null }];
  const parked = before.map((b) => (b.setup === null ? { ...b, setup: openSetup(doc) } : b));
  return withSetup({ ...doc, nextId: next + 1 }, { stock, toolpaths: [] }, [...parked, { id: `B${next}`, name, setup: null }]);
}

/** After the open board's material was edited: boards of the same material cut with the same numbers. */
export function shareMaterial(doc: BilldDocument, before: Material | undefined): BilldDocument {
  const m = doc.stock?.material;
  if (!doc.boards || !m || m === before || m.id !== before?.id) return doc;
  const bits = new Set(m.tools.map((t) => t.id));
  const fix = (t: Toolpath): Toolpath => (bits.has(t.toolId) ? t : { ...t, toolId: bitFor(t.op, m) });
  return {
    ...doc,
    boards: doc.boards.map((b) =>
      b.setup?.stock.material.id === m.id ? { ...b, setup: { ...b.setup, stock: { ...b.setup.stock, material: m }, toolpaths: b.setup.toolpaths.map(fix) } } : b,
    ),
  };
}

function moveSetup(doc: BilldDocument, s: BoardSetup, moved: ReadonlySet<string>, dx: number, dy: number, rekey: Readonly<Record<string, string>>): BoardSetup {
  const shift = <T extends { minX: number; minY: number; maxX: number; maxY: number }>(b: T): T => ({ ...b, minX: b.minX + dx, minY: b.minY + dy, maxX: b.maxX + dx, maxY: b.maxY + dy });
  const { size } = s.stock;
  let xyZero = s.stock.xyZero;
  if (xyZero.kind === 'xy') xyZero = { kind: 'xy', x: xyZero.x + dx, y: xyZero.y + dy };
  else if (xyZero.kind === 'point' && !moved.has(xyZero.pointId)) {
    // Zero was on a point that stays behind: it keeps its spot on the board.
    const p = doc.sketch.points[xyZero.pointId];
    if (p) xyZero = { kind: 'xy', x: p.x + dx, y: p.y + dy };
  }
  // The place moved by hand, so an equation for it no longer counts.
  const { x: _x, y: _y, ...exprs } = s.stock.exprs ?? {};
  void [_x, _y];
  return {
    stock: { ...s.stock, ...(s.stock.exprs ? { exprs } : {}), size: size.kind === 'box' ? shift(size) : size.kind === 'side' ? { ...size, x: size.x + dx, y: size.y + dy } : size, xyZero },
    ...(s.sheets ? { sheets: { ...s.sheets, box: shift(s.sheets.box) } } : {}),
    toolpaths: s.toolpaths.map((t) => ({
      ...t,
      ...(rekey[t.id] ? { key: rekey[t.id]! } : {}),
      ...(t.tabPoints ? { tabPoints: t.tabPoints.map((q) => ({ x: q.x + dx, y: q.y + dy })) } : {}),
    })),
  };
}

function splitSheets(doc: BilldDocument, cmd: Extract<BoardCommand, { type: 'splitSheets' }>): Result {
  const { sheets, stock } = doc;
  if (!stock || !sheets || sheets.count < 2) return { ok: false, error: 'There is only one sheet' };
  if (doc.toolpaths.some((t) => t.inlay)) return { ok: false, error: 'Sheets with an inlay can’t be split' };
  if (cmd.sheets.length !== sheets.count) return { ok: false, error: 'The sheets have changed' };
  let next = doc.nextId;
  let out: BilldDocument = doc;
  cmd.sheets.forEach((part, k) => {
    const dx = k * sheets.pitch;
    const box = { ...sheets.box, minX: sheets.box.minX + dx, maxX: sheets.box.maxX + dx };
    const ids = new Map(part.toolpaths.map(({ id }) => [id, k === 0 ? id : `T${next++}`]));
    const toolpaths = part.toolpaths.flatMap(({ id, shapes }): Toolpath[] => {
      const t = doc.toolpaths.find((x) => x.id === id);
      if (!t) return [];
      const own = shapes && t.shapes ? { ...t, shapes } : t;
      if (k === 0) return [own];
      const to = ids.get(id)!;
      // Clearing stays with the copy of its V-carve, rest machining with that of its pocket.
      const first = leaderOf(t);
      const lead = first && ids.get(first);
      if (first && !lead) return [];
      return [{ ...own, id: to, key: t.shapes || t.carve || lead ? to : t.key, ...(lead ? (t.clears ? { clears: lead } : { rest: lead }) : {}) }];
    });
    const moved = moveSetup(doc, { stock: { ...stock, thickness: part.thickness, modelAt: part.modelAt }, toolpaths }, new Set(), dx, 0, {});
    // A size read from a drawn shape is only true of the first sheet.
    const size: Stock['size'] = k > 0 && stock.size.kind === 'shape' ? { kind: 'box', ...box } : moved.stock.size;
    // Keeping one sheet each leaves the toolpaths of nested holes tied to them.
    const setup: BoardSetup = { stock: { ...(k === 0 ? { ...stock, thickness: part.thickness, modelAt: part.modelAt } : moved.stock), size }, sheets: { count: 1, pitch: sheets.pitch, active: 0, box }, toolpaths };
    if (k === 0) out = withSetup(out, setup, out.boards ?? [{ id: `B${next++}`, name: 'Stock 1', setup: null }]);
    else out = { ...out, boards: [...out.boards!, { id: `B${next++}`, name: nextBoardName(out), setup }] };
  });
  return { ok: true, doc: { ...out, nextId: next } };
}

export function applyBoardCommand(doc: BilldDocument, cmd: BoardCommand): Result {
  if (cmd.type === 'addBoard') {
    if (!doc.stock) return { ok: false, error: 'Set up stock first' };
    const err = cmd.stock.size.kind === 'inlay' ? 'Only an inlay adds a plug' : checkStock(doc, cmd.stock);
    if (err) return { ok: false, error: err };
    const name = cmd.name?.trim() || (cmd.stock.size.kind === 'side' ? nextSideName(doc, cmd.stock.size.edge) : nextBoardName(doc));
    const taken = checkBoardName(doc.boards ?? [{ id: '', name: 'Stock 1', setup: null }], name);
    if (taken) return { ok: false, error: taken };
    // The lines that show a side are drawn for each setup afresh.
    const { size } = cmd.stock;
    return { ok: true, doc: withNewBoard(doc, size.kind === 'side' ? { ...cmd.stock, size: { ...size, curves: [] } } : cmd.stock, name) };
  }
  if (cmd.type === 'splitSheets') return splitSheets(doc, cmd);
  const board = doc.boards?.find((b) => b.id === cmd.id);
  if (!board) return { ok: false, error: 'That stock is gone' };
  const boards = doc.boards!;
  switch (cmd.type) {
    case 'setActiveBoard':
      return { ok: true, doc: openBoard(doc, cmd.id) };
    case 'renameBoard': {
      const name = cmd.name.trim();
      const err = checkBoardName(boards, name, cmd.id);
      if (err) return { ok: false, error: err };
      return name === board.name ? { ok: true, doc } : { ok: true, doc: { ...doc, boards: boards.map((b) => (b.id === cmd.id ? { ...b, name } : b)) } };
    }
    case 'removeBoard': {
      if (board.inlay) return { ok: true, doc: withoutInlay(doc, board.inlay) };
      if (boards.filter((b) => !b.inlay).length === 1) return { ok: false, error: 'A job keeps at least one stock' };
      // Its inlays go with it, plugs and all.
      const left = setupOf(doc, board).toolpaths.reduce((d, t) => (t.inlay ? withoutInlay(d, t.inlay) : d), doc);
      const rest = left.boards!;
      const at = rest.findIndex((b) => b.id === cmd.id);
      const beside = [...rest.slice(at + 1), ...rest.slice(0, at).reverse()].find((b) => !b.inlay)!;
      // The lines that showed a part from the side go; what was drawn over them stays.
      const { size } = setupOf(left, rest[at]!).stock;
      const lines = new Set(size.kind === 'side' ? size.curves : []);
      const curves = Object.fromEntries(Object.entries(left.sketch.curves).filter(([id]) => !lines.has(id)));
      const cleared = lines.size ? { ...left, sketch: pruneOrphans({ points: left.sketch.points, curves }) } : left;
      const next = rest[at]!.setup === null ? openBoard(cleared, beside.id) : cleared;
      return { ok: true, doc: { ...next, boards: next.boards!.filter((b) => b.id !== cmd.id) } };
    }
    case 'moveBoard': {
      if (board.inlay) return { ok: false, error: 'A plug stays beside the other stock' };
      if (!Number.isFinite(cmd.dx) || !Number.isFinite(cmd.dy)) return { ok: false, error: 'Distance is not a number' };
      // A pattern all on this board moves with it; one that reaches over to another becomes ordinary shapes.
      const loose = loosenPatterns(doc, [{ ids: cmd.ids, copy: false }]);
      if (typeof loose === 'string') return { ok: false, error: loose };
      const m = translate(cmd.dx, cmd.dy);
      let { sketch, patterns } = loose;
      if (cmd.ids.length) {
        const r = transformCurves(loose, { type: 'transformCurves', ids: cmd.ids, m });
        if (!r.ok) return r;
        sketch = r.doc.sketch;
        const carried = carryPatterns(loose, patterns, cmd.ids, m, sketch.points);
        if (typeof carried === 'string') return { ok: false, error: carried };
        patterns = carried;
      }
      const setup = setupOf(loose, loose.boards!.find((b) => b.id === cmd.id)!);
      const moved = new Set(Object.keys(doc.sketch.points).filter((id) => sketch.points[id] !== doc.sketch.points[id]));
      const next = moveSetup(doc, setup, moved, cmd.dx, cmd.dy, cmd.rekey ?? {});
      // Dimensions from this board's shapes to anything that stays behind go.
      const ruled = rulesAfterMove({ ...loose, sketch, patterns }, new Set([...cmd.ids, ...moved]));
      const out = cmd.models?.length ? { ...ruled, reliefs: ruled.reliefs?.map((r) => (cmd.models!.includes(r.id) ? { ...r, x: r.x + cmd.dx, y: r.y + cmd.dy } : r)) } : ruled;
      if (board.setup === null) return { ok: true, doc: withSetup(out, next, loose.boards!) };
      return { ok: true, doc: { ...out, boards: loose.boards!.map((b) => (b.id === cmd.id ? { ...b, setup: next } : b)) } };
    }
  }
}
