// Commands for inlays. An inlay is stored once, as its shapes and a few
// lengths; the plug gets a stock of its own beside the others, and each half
// gets its toolpaths. What those cut is worked out from the inlay (see
// cam/inlayPlan.ts), so nothing here copies the drawing.

import { checkBoardName, openBoard, setupOf } from './boardCommands';
import { bitFor, checkStock, insertInOrder } from './camCommands';
import type { BilldDocument, Board, BoardSetup, Inlay, Material, Stock, Tool, Toolpath } from './model';

type Lengths = Pick<Inlay, 'shapes' | 'pocketDepth' | 'glueGap' | 'sawGap' | 'clearance'>;

export type InlayCommand =
  /** Inlay some shapes into the open stock, with the plug on new stock of the given thickness. */
  | ({ readonly type: 'addInlay'; readonly kind: Inlay['kind']; readonly name?: string; /** mm */ readonly thickness: number } & Lengths)
  | { readonly type: 'updateInlay'; readonly id: string; readonly patch: Partial<Lengths & { readonly name: string; readonly thickness: number }> }
  /** Take an inlay away with its plug and all its toolpaths. */
  | { readonly type: 'deleteInlay'; readonly id: string };

type Result = { ok: true; doc: BilldDocument } | { ok: false; error: string };

/** Material left around a new plug for clamps, mm. */
const PLUG_MARGIN = 12.7;

export function checkInlay(n: Inlay): string | null {
  const least = (v: number, min: number) => Number.isFinite(v) && v >= min;
  if (!n.name.trim()) return 'Name is empty';
  if (n.shapes.length === 0) return 'Pick the shapes to inlay';
  if (!(least(n.pocketDepth, 0) && n.pocketDepth > 0)) return 'Pocket depth must be more than zero';
  if (!least(n.glueGap, 0)) return 'Glue gap can’t be less than zero';
  if (n.kind === 'v' && n.glueGap >= n.pocketDepth) return 'Glue gap must be less than the pocket depth';
  if (!(least(n.sawGap, 0) && (n.sawGap > 0 || n.kind === 'straight'))) return 'Saw gap must be more than zero';
  if (!least(n.clearance, 0)) return 'Clearance can’t be less than zero';
  return null;
}

/** The stock an inlay's plug is cut from. */
export const plugBoard = (doc: BilldDocument, id: string): Board | undefined => doc.boards?.find((b) => b.inlay === id);

/** The stock an inlay is set into. */
export const workBoard = (doc: BilldDocument, id: string): Board | undefined => doc.boards?.find((b) => !b.inlay && setupOf(doc, b).toolpaths.some((t) => t.inlay === id));

/** What an inlay's halves are called: a V-carved plug is cut from the back, a straight insert from the front. */
export const halfName = (n: Pick<Inlay, 'kind'>) => (n.kind === 'v' ? 'plug' : 'insert');

/** The job with every board's setup passed through `f`, the open one's too. */
function eachSetup(doc: BilldDocument, f: (s: BoardSetup, b: Board) => BoardSetup): BilldDocument {
  let out = doc;
  for (const b of doc.boards ?? []) {
    const was = setupOf(doc, b);
    const now = f(was, b);
    if (now === was) continue;
    if (b.setup === null) out = { ...out, stock: now.stock, toolpaths: now.toolpaths };
    else out = { ...out, boards: out.boards!.map((x) => (x.id === b.id ? { ...x, setup: now } : x)) };
  }
  return out;
}

/** The job without an inlay: its plug's stock and its toolpaths go too. */
export function withoutInlay(doc: BilldDocument, id: string): BilldDocument {
  const plug = plugBoard(doc, id);
  const work = workBoard(doc, id) ?? doc.boards?.find((b) => !b.inlay);
  const on = plug?.setup === null && work ? openBoard(doc, work.id) : doc;
  const cleared = eachSetup(on, (s) => {
    const mine = new Set(s.toolpaths.filter((t) => t.inlay === id).map((t) => t.id));
    return mine.size ? { ...s, toolpaths: s.toolpaths.filter((t) => !mine.has(t.id) && !mine.has(t.clears ?? '')) } : s;
  });
  const { inlays, ...rest } = cleared;
  const left = inlays?.filter((n) => n.id !== id) ?? [];
  return { ...rest, boards: rest.boards?.filter((b) => b.inlay !== id), ...(left.length ? { inlays: left } : {}) };
}

/** After a V-bit was changed on one half: the other half has to use the same angle, so it gets the same bit if it has it. */
export function matchBits(doc: BilldDocument, toolpathId: string): BilldDocument {
  const t = doc.toolpaths.find((x) => x.id === toolpathId);
  if (!t?.inlay || t.op !== 'vcarve') return doc;
  return eachSetup(doc, (s) => {
    if (!s.stock.material.tools.some((x) => x.id === t.toolId) || !s.toolpaths.some((x) => x.inlay === t.inlay && x.op === 'vcarve' && x.toolId !== t.toolId)) return s;
    return { ...s, toolpaths: s.toolpaths.map((x) => (x.inlay === t.inlay && x.op === 'vcarve' ? { ...x, toolId: t.toolId } : x)) };
  });
}

/** The V-bit a new inlay starts with: the narrowest angle that is wide enough for both halves, else the usual one. */
function vbitFor(m: Material, deepest: number): string {
  const fits = (t: Tool) => t.type === 'vbit' && !!t.angle && 2 * deepest * Math.tan((t.angle * Math.PI) / 360) <= t.diameter;
  const angle = (t: Tool) => t.angle!;
  return m.tools.filter(fits).sort((a, b) => angle(a) - angle(b))[0]?.id ?? bitFor('vcarve', m);
}

function addInlay(doc: BilldDocument, cmd: Extract<InlayCommand, { type: 'addInlay' }>): Result {
  if (!doc.stock) return { ok: false, error: 'Set up stock first' };
  if (doc.stock.size.kind === 'inlay') return { ok: false, error: 'Open the stock to inlay first' };
  let next = doc.nextId;
  const names = new Set(doc.inlays?.map((n) => n.name));
  const free = () => {
    for (let n = 1; ; n++) if (!names.has(`Inlay ${n}`)) return `Inlay ${n}`;
  };
  const { kind, shapes, pocketDepth, glueGap, sawGap, clearance } = cmd;
  const inlay: Inlay = { id: `N${next++}`, name: cmd.name?.trim() || free(), kind, shapes, pocketDepth, glueGap, sawGap, clearance };
  const err = checkInlay(inlay);
  if (err) return { ok: false, error: err };

  const { material: m, xyZero, zZero, safeZ, endAt } = doc.stock;
  const row = (name: string, op: Toolpath['op'], toolId: string, tabs = 0): Toolpath => {
    const id = `T${next++}`;
    return { id, key: id, name: `${inlay.name} ${name}`, op, toolId, direction: 'climb', tabs, enabled: true, inlay: inlay.id };
  };
  const vbit = vbitFor(m, Math.max(pocketDepth, pocketDepth - glueGap + sawGap));
  const half = halfName(inlay);
  // One bit cuts both halves of a straight inlay, so their corners match.
  const cleared = (v: Toolpath): Toolpath[] => {
    const { inlay: _of, ...mill } = row('', 'pocket', m.pocketTool);
    void _of;
    return [{ ...mill, name: `${v.name} clearing`, clears: v.id }, v];
  };
  const work = kind === 'v' ? cleared(row('pocket', 'vcarve', vbit)) : [row('pocket', 'pocket', m.profileTool)];
  const plug = kind === 'v' ? [...cleared(row(half, 'vcarve', vbit)), row('cutout', 'profileOutside', m.profileTool, 4)] : [row(half, 'profileOutside', m.profileTool, 4)];
  const stock: Stock = {
    size: { kind: 'inlay', margin: PLUG_MARGIN },
    thickness: { kind: 'custom', t: cmd.thickness },
    modelAt: 'top',
    zZero,
    xyZero: xyZero.kind === 'anchor' ? xyZero : { kind: 'anchor', fx: 0, fy: 0 },
    safeZ,
    ...(endAt ? { endAt } : {}),
    material: m,
  };
  const badStock = checkStock(doc, stock);
  if (badStock) return { ok: false, error: badStock };
  const boards: readonly Board[] = doc.boards ?? [{ id: `B${next++}`, name: 'Stock 1', setup: null }];
  let name = `${inlay.name} ${half}`;
  for (let n = 2; checkBoardName(boards, name); n++) name = `${inlay.name} ${half} ${n}`;
  const board: Board = { id: `B${next++}`, name, setup: { stock, toolpaths: plug }, inlay: inlay.id };
  return {
    ok: true,
    doc: { ...doc, toolpaths: insertInOrder(doc.toolpaths, work), boards: [...boards, board], inlays: [...(doc.inlays ?? []), inlay], nextId: next },
  };
}

function updateInlay(doc: BilldDocument, cmd: Extract<InlayCommand, { type: 'updateInlay' }>): Result {
  const old = doc.inlays?.find((n) => n.id === cmd.id);
  if (!old) return { ok: false, error: 'That inlay is gone' };
  const { thickness, name, ...lengths } = cmd.patch;
  const inlay: Inlay = { ...old, ...lengths, name: name === undefined ? old.name : name.trim() };
  const err = checkInlay(inlay) ?? (doc.inlays!.some((n) => n !== old && n.name === inlay.name) ? `There is already an inlay called ${inlay.name}` : null);
  if (err) return { ok: false, error: err };
  if (thickness !== undefined && !(Number.isFinite(thickness) && thickness > 0)) return { ok: false, error: 'Thickness must be more than zero' };
  let out: BilldDocument = { ...doc, inlays: doc.inlays!.map((n) => (n === old ? inlay : n)) };
  if (thickness !== undefined) out = eachSetup(out, (s, b) => (b.inlay === inlay.id ? { ...s, stock: { ...s.stock, thickness: { kind: 'custom', t: thickness } } } : s));
  if (inlay.name !== old.name) {
    // Names the user hasn't changed follow the inlay's.
    const renamed = (s: string) => (s.startsWith(`${old.name} `) ? inlay.name + s.slice(old.name.length) : s);
    out = eachSetup(out, (s) => ({ ...s, toolpaths: s.toolpaths.map((t) => (t.inlay === inlay.id || s.toolpaths.some((x) => x.id === t.clears && x.inlay === inlay.id) ? { ...t, name: renamed(t.name) } : t)) }));
    const plug = plugBoard(out, inlay.id)!;
    const now = renamed(plug.name);
    if (!checkBoardName(out.boards!, now, plug.id)) out = { ...out, boards: out.boards!.map((b) => (b.id === plug.id ? { ...b, name: now } : b)) };
  }
  return { ok: true, doc: out };
}

export function applyInlayCommand(doc: BilldDocument, cmd: InlayCommand): Result {
  if (cmd.type === 'addInlay') return addInlay(doc, cmd);
  if (cmd.type === 'updateInlay') return updateInlay(doc, cmd);
  if (!doc.inlays?.some((n) => n.id === cmd.id)) return { ok: false, error: 'That inlay is gone' };
  return { ok: true, doc: withoutInlay(doc, cmd.id) };
}
