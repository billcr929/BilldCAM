// Commands for the CAM panel: stock setup and accepted toolpaths.

import { checkBit } from './bits';
import { changeSetups } from './setups';
import type { BilldDocument, CutNumbers, Exprs, Material, ReliefCut, ReliefOp, Stock, Toolpath } from './model';

export type ToolpathSpec = Omit<Toolpath, 'id'>;
/**
 * `exprs` holds only the boxes that change: an equation, or undefined to take
 * it away. A cutting number or tab count sent without one replaces the equation
 * behind it; finish passes are sent whole, so theirs go only when named here.
 */
export type ToolpathPatch = Partial<Omit<Toolpath, 'id' | 'key' | 'exprs'>> & { readonly exprs?: Readonly<Record<string, string | undefined>> };

export type CamCommand =
  | { readonly type: 'setStock'; readonly stock: Stock; /** Jobs with boards: the open board's new name. */ readonly boardName?: string }
  | { readonly type: 'clearStock' }
  /** Accept smart CAM proposals; they are placed in cutting order. */
  | { readonly type: 'acceptToolpaths'; readonly toolpaths: readonly ToolpathSpec[] }
  /** A toolpath made by hand: it cuts picked shapes, and its key is its own id. */
  | { readonly type: 'addToolpath'; readonly toolpath: Omit<ToolpathSpec, 'key'> }
  | { readonly type: 'updateToolpath'; readonly id: string; readonly patch: ToolpathPatch }
  /**
   * Make a toolpath's own cutting numbers the bit's numbers for this material.
   * `numbers` are what its equations work out to now; the bit keeps plain numbers.
   */
  | { readonly type: 'saveToBit'; readonly id: string; readonly numbers?: CutNumbers }
  /** Clear a V-carve's flat floor with an end mill first, or (null) leave it all to the V-bit. */
  | { readonly type: 'setClearing'; readonly id: string; readonly toolId: string | null }
  /** Clean up behind a pocket with a smaller end mill, or (null) don't. */
  | { readonly type: 'setRest'; readonly id: string; readonly toolId: string | null }
  | { readonly type: 'deleteToolpath'; readonly id: string }
  /** Put a toolpath and those that follow it back as they were (none: take it away), where it is in the cutting order. Cancel in its settings. */
  | { readonly type: 'restoreToolpath'; readonly id: string; readonly toolpaths: readonly Toolpath[] }
  /** Put a toolpath at another place in the cutting order (0 = first). */
  | { readonly type: 'moveToolpath'; readonly id: string; readonly to: number };

type Result = { ok: true; doc: BilldDocument } | { ok: false; error: string };

export const CUT_KEYS = ['rpm', 'feed', 'plunge', 'stepdown', 'stepover'] as const;

const pos = (v: number) => Number.isFinite(v) && v > 0;

export function checkMaterial(m: Material): string | null {
  if (!m.name.trim()) return 'Material has no name';
  const ids = new Set(m.tools.map((t) => t.id));
  for (const t of m.tools) {
    const err = checkBit(t) ?? (t.start && checkCut(t.start));
    if (err) return `${t.name}: ${err}`;
  }
  if (!ids.has(m.pocketTool) || !ids.has(m.profileTool)) return 'Material names a bit that is not in its list';
  for (const c of m.cuts) {
    if (!ids.has(c.toolId)) return 'Material names a bit that is not in its list';
    const err = checkCut(c);
    if (err) return err;
  }
  if (!pos(m.tabWidth) || !pos(m.tabHeight)) return 'Tab size must be more than zero';
  return null;
}

function checkCut(c: CutNumbers): string | null {
  if (c.rpm !== undefined && !pos(c.rpm)) return 'Spindle speed must be more than zero';
  if (c.feed !== undefined && !pos(c.feed)) return 'Feed rate must be more than zero';
  if (c.plunge !== undefined && !pos(c.plunge)) return 'Plunge rate must be more than zero';
  if (c.stepdown !== undefined && !pos(c.stepdown)) return 'Pass depth must be more than zero';
  if (c.stepover !== undefined && !(Number.isFinite(c.stepover) && c.stepover >= 0.05 && c.stepover <= 0.9)) return 'Stepover must be 5% to 90%';
  return null;
}

/** mm. Farther than any router reaches, so a slip of the keyboard is caught. */
export const FARTHEST_END = 400 * 25.4;
export const HIGHEST_END = 40 * 25.4;

export function checkStock(doc: BilldDocument, s: Stock): string | null {
  const z = s.size;
  if (z.kind === 'box') {
    if (![z.minX, z.minY, z.maxX, z.maxY].every(Number.isFinite)) return 'Stock size is not a number';
    if (z.maxX - z.minX <= 0 || z.maxY - z.minY <= 0) return 'Stock width and depth must be more than zero';
  } else if (z.kind === 'shape') {
    if (!Number.isFinite(z.margin) || z.margin < 0) return 'Margin can’t be less than zero';
  } else if (z.kind === 'inlay') {
    if (!Number.isFinite(z.margin) || z.margin < 0) return 'Margin can’t be less than zero';
    if (s.thickness.kind !== 'custom') return 'Enter the plug’s thickness';
    if (s.xyZero.kind !== 'anchor') return 'X/Y zero must be a corner, edge or centre';
  } else if (z.kind === 'side') {
    if (!Number.isFinite(z.margin) || z.margin < 0) return 'Margin can’t be less than zero';
    if (!Number.isFinite(z.x) || !Number.isFinite(z.y)) return 'Stock place is not a number';
    if (s.twoSided) return 'Set up the other side as stock of its own';
  } else return 'Unknown stock size';
  if (s.thickness.kind === 'custom' && !pos(s.thickness.t)) return 'Thickness must be more than zero';
  if (s.modelAt !== 'top' && s.modelAt !== 'bottom') return 'Model position must be top or bottom';
  if (s.zZero !== 'top' && s.zZero !== 'bottom') return 'Z zero must be top or bottom';
  const xy = s.xyZero;
  if (xy.kind === 'anchor') {
    if (![0, 0.5, 1].includes(xy.fx) || ![0, 0.5, 1].includes(xy.fy)) return 'X/Y zero is not a corner, edge or centre';
  } else if (xy.kind === 'point') {
    if (!doc.sketch.points[xy.pointId]) return 'X/Y zero point is not in the sketch';
  } else if (xy.kind === 'xy') {
    if (!Number.isFinite(xy.x) || !Number.isFinite(xy.y)) return 'X/Y zero is not a number';
  } else return 'Unknown X/Y zero';
  if (!(Number.isFinite(s.safeZ) && s.safeZ > 0)) return 'Safe Z must be more than zero';
  const end = s.endAt;
  if (end) {
    if (![end.x, end.y].every((v) => Number.isFinite(v) && Math.abs(v) <= FARTHEST_END)) return 'End position must be within 400" of X/Y zero';
    if (!(end.z > 0 && end.z <= HIGHEST_END)) return 'End height must be more than zero, up to 40"';
  }
  const two = s.twoSided;
  if (two) {
    if (two.turn !== 'leftRight' && two.turn !== 'frontBack') return 'Turn must be left to right or front to back';
    if (two.first !== 'top' && two.first !== 'bottom') return 'First side must be top or bottom';
    const p = two.pins;
    if (p) {
      if (!pos(p.diameter)) return 'Pin diameter must be more than zero';
      if (!pos(p.near) || !pos(p.far)) return 'Pin distance from the edge must be more than zero';
      if (!(Number.isFinite(p.into) && p.into >= 0)) return 'Pin depth into the table can’t be less than zero';
    }
  }
  const tiling = s.tiling;
  if (tiling) {
    if (tiling.axis !== 'x' && tiling.axis !== 'y') return 'The board must slide along X or Y';
    if (!pos(tiling.reach)) return 'Machine travel must be more than zero';
    const p = tiling.pins;
    if (p) {
      if (!pos(p.diameter)) return 'Pin diameter must be more than zero';
      if (!pos(p.end) || !pos(p.near) || !pos(p.far)) return 'Pin distance from the edge must be more than zero';
      if (!(Number.isFinite(p.into) && p.into >= 0)) return 'Pin depth into the table can’t be less than zero';
    }
  }
  return checkMaterial(s.material);
}

/**
 * When the sketch point X/Y zero was picked on is deleted, zero stays at the
 * spot the point had, on every stock setup, so a job never points at something
 * that isn't there.
 */
export function holdZero(before: BilldDocument, after: BilldDocument): BilldDocument {
  if (before.sketch.points === after.sketch.points) return after;
  return changeSetups(after, {
    stock: (s) => {
      const xy = s.xyZero;
      if (xy.kind !== 'point' || after.sketch.points[xy.pointId]) return s;
      const p = before.sketch.points[xy.pointId];
      return p ? { ...s, xyZero: { kind: 'xy', x: p.x, y: p.y } } : s;
    },
  });
}

/** Steepest slope a ramp may be given, degrees. */
export const validRampAngle = (v: number) => Number.isFinite(v) && v >= 0.5 && v <= 45;

export function checkToolpath(doc: BilldDocument, t: ToolpathPatch): string | null {
  if (t.name !== undefined && !t.name.trim()) return 'Name is empty';
  if (t.op !== undefined && !Object.hasOwn(RANK, t.op)) return 'Unknown operation';
  const carveErr = t.carve && checkCarve(t.carve);
  if (carveErr) return carveErr;
  if (t.toolId !== undefined && !doc.stock?.material.tools.some((x) => x.id === t.toolId)) return 'That bit is not in the material’s list';
  if (t.direction !== undefined && t.direction !== 'climb' && t.direction !== 'conventional') return 'Direction must be climb or conventional';
  if (t.tabs !== undefined && !(Number.isInteger(t.tabs) && t.tabs >= 0 && t.tabs <= 32)) return 'Tabs must be a whole number from 0 to 32';
  if (t.restFrom !== undefined && !(Number.isFinite(t.restFrom) && t.restFrom > 0)) return 'The bigger bit’s size must be more than zero';
  for (const k of ['tabWidth', 'tabHeight'] as const) if (t[k] !== undefined && !(Number.isFinite(t[k]) && t[k]! > 0)) return `Tab ${k === 'tabWidth' ? 'width' : 'height'} must be more than zero`;
  if (t.tabShape !== undefined && t.tabShape !== 'angled' && t.tabShape !== 'domed') return 'Tab shape must be square, angled or domed';
  if (t.tabPoints !== undefined && !(t.tabPoints.length <= 32 && t.tabPoints.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y)))) return 'Up to 32 tab points';
  if (t.shapes !== undefined && !(Array.isArray(t.shapes) && t.shapes.every((k) => typeof k === 'string'))) return 'Shapes are damaged';
  if (t.startDepth !== undefined && !(Number.isFinite(t.startDepth) && t.startDepth >= 0)) return 'Start depth can’t be less than zero';
  if (t.cutDepth !== undefined && !pos(t.cutDepth)) return 'Cut depth must be more than zero';
  if (t.side !== undefined && t.side !== 'bottom') return 'Unknown side';
  for (const x of [t.startDepthUnits, t.cutDepthUnits]) if (x !== undefined && x !== 'in' && x !== 'mm') return 'Unknown units';
  for (const e of [t.startDepthExpr, t.cutDepthExpr]) if (e !== undefined && (typeof e !== 'string' || !e.trim())) return 'Equation is empty';
  for (const v of [t.leaveSides, t.leaveBottom]) if (v !== undefined && !(Number.isFinite(v) && Math.abs(v) <= 25.4)) return 'Material to leave must be within 1"';
  if (t.rampAngle !== undefined && !validRampAngle(t.rampAngle)) return 'Ramp angle must be 0.5° to 45°';
  for (const e of Object.values(t.exprs ?? {})) if (e !== undefined && (typeof e !== 'string' || !e.trim())) return 'Equation is empty';
  const bf = t.bottomFinish;
  if (bf) {
    if (!(Number.isInteger(bf.passes) && bf.passes >= 1 && bf.passes <= 10)) return 'Finish passes must be 1 to 10';
    if (!(Number.isFinite(bf.leave) && bf.leave >= 0)) return 'Floor allowance can’t be less than zero';
    if (bf.stepover !== undefined && !(Number.isFinite(bf.stepover) && bf.stepover >= 0.05 && bf.stepover <= 0.9)) return 'Finish stepover must be 5% to 90%';
  }
  const sf = t.sideFinish;
  if (sf) {
    if (!(Number.isInteger(sf.passes) && sf.passes >= 1 && sf.passes <= 10)) return 'Finish passes must be 1 to 10';
    if (sf.step !== undefined && !pos(sf.step)) return 'Finish step must be more than zero';
    if (sf.depth !== undefined && !pos(sf.depth)) return 'Finish pass depth must be more than zero';
    if (sf.feed !== undefined && !pos(sf.feed)) return 'Finish feed rate must be more than zero';
  }
  return checkCut(t);
}

function patchExprs(old: Exprs | undefined, patch: Readonly<Record<string, string | undefined>>): Exprs | undefined {
  const next = Object.entries({ ...old, ...patch }).filter((e): e is [string, string] => e[1] !== undefined);
  return next.length ? Object.fromEntries(next) : undefined;
}

/** The bit a new toolpath starts with. A V-carve takes the first V-bit and 3D finishing the first ball nose; without one it takes the pocket bit, and says so when planned. */
export function bitFor(op: Toolpath['op'], m: Material): string {
  if (op === 'vcarve') return m.tools.find((t) => t.type === 'vbit')?.id ?? m.pocketTool;
  if (op === 'relief3dFinish') return m.tools.find((t) => t.type === 'ball' || t.type === 'taperball')?.id ?? m.profileTool;
  return op === 'pocket' || op === 'relief3dRough' ? m.pocketTool : m.profileTool;
}

/** The toolpath that clears a V-carve's flat floor. */
export const clearingFor = (toolpaths: readonly Toolpath[], id: string): Toolpath | undefined => toolpaths.find((t) => t.clears === id);

/** The toolpath that cuts what a pocket's bit left. */
export const restFor = (toolpaths: readonly Toolpath[], id: string): Toolpath | undefined => toolpaths.find((t) => t.rest === id);

/** Can a smaller bit follow this toolpath? */
export const takesRest = (t: Toolpath): boolean => t.op === 'pocket' && t.clears === undefined && t.rest === undefined && t.inlay === undefined;

/** The toolpath whose shapes and depths this one cuts, when it has none of its own. */
export const leaderOf = (t: Toolpath): string | undefined => t.clears ?? t.rest;

/** Can `lead` still have `t` behind (or in front of) it? */
export const leads = (lead: Toolpath, t: Toolpath): boolean => (t.clears !== undefined ? t.clears === lead.id && lead.op === 'vcarve' : t.rest === lead.id && takesRest(lead));

/** The end mill rest machining starts with: the biggest one smaller than the pocket's. */
export function restBit(t: Pick<Toolpath, 'toolId'>, m: Material): string | null {
  const size = m.tools.find((x) => x.id === t.toolId)?.diameter ?? 0;
  const smaller = m.tools.filter((x) => x.type === 'flat' && x.diameter < size - 1e-6);
  return smaller.sort((a, b) => b.diameter - a.diameter)[0]?.id ?? null;
}

/** The toolpath, cutting the given face. */
function onSide(t: Toolpath, side: Toolpath['side']): Toolpath {
  if (t.side === side) return t;
  const { side: _old, ...rest } = t;
  void _old;
  return side ? { ...rest, side } : rest;
}

const RANK: Record<Toolpath['op'], number> = { pocket: 0, relief3dRough: 1, relief3dFinish: 2, vcarve: 3, profileInside: 4, profileOutside: 5 };

/** Clearing goes with the V-carve it is for. Rest machining comes after all pockets, so small bits run together. */
const rankOf = (t: Toolpath): number => (t.clears ? RANK.vcarve : t.rest ? 0.5 : RANK[t.op]);

/** Is this one of the 3D toolpaths? */
export const isReliefOp = (op: Toolpath['op']): op is ReliefOp => op === 'relief3dRough' || op === 'relief3dFinish';

/** Why the 3D settings of a toolpath make no sense, or null. */
export function checkCarve(c: ReliefCut): string | null {
  if (typeof c.relief !== 'string') return 'Pick the 3D model to carve';
  if (c.area !== 'outline' && c.area !== 'box') return 'Unknown carving area';
  if (c.leave !== undefined && !(Number.isFinite(c.leave) && c.leave >= 0)) return 'Material to leave can’t be less than zero';
  if (c.angle !== undefined && !(Number.isFinite(c.angle) && Math.abs(c.angle) <= 360)) return 'Line angle must be 360° or less';
  return null;
}

/** Pockets first, then 3D carving, then inside profiles, then outside profiles, so the part stays held until the end. */
export function cuttingOrder(list: readonly Toolpath[]): Toolpath[] {
  return list
    .map((t, i) => ({ t, i }))
    .sort((a, b) => rankOf(a.t) - rankOf(b.t) || a.i - b.i)
    .map((x) => x.t);
}

/**
 * Add new toolpaths without disturbing the order the user set: each goes
 * after the last one of its kind or earlier (pockets, then inside, then
 * outside profiles), so a new pocket doesn't land after the cut-outs.
 */
export function insertInOrder(list: readonly Toolpath[], added: readonly Toolpath[]): Toolpath[] {
  const out = [...list];
  for (const t of cuttingOrder(added)) {
    let at = 0;
    out.forEach((x, i) => {
      if (rankOf(x) <= rankOf(t)) at = i + 1;
    });
    out.splice(at, 0, t);
  }
  return out;
}

/** What an inlay sets for its toolpaths. */
const INLAY_SETS = ['inlay', 'op', 'shapes', 'startDepth', 'startDepthExpr', 'cutDepth', 'cutDepthExpr', 'leaveSides', 'leaveBottom'] as const;

export function applyCamCommand(doc: BilldDocument, cmd: CamCommand): Result {
  switch (cmd.type) {
    case 'setStock': {
      const err = checkStock(doc, cmd.stock);
      if (err) return { ok: false, error: err };
      const z = cmd.stock.size;
      if ((z.kind === 'inlay') !== !!doc.boards?.some((b) => b.setup === null && b.inlay)) return { ok: false, error: 'The plug’s size follows the inlay' };
      const now = doc.stock?.size;
      if ((z.kind === 'side') !== (now?.kind === 'side')) return { ok: false, error: z.kind === 'side' ? 'Add a side as stock of its own' : 'The size follows the part' };
      const stock: Stock = z.kind === 'side' && now?.kind === 'side' ? { ...cmd.stock, size: { ...z, curves: now.curves } } : cmd.stock;
      if (doc.sheets && doc.sheets.count > 1 && z.kind === 'box' && z.maxX - z.minX > doc.sheets.pitch) return { ok: false, error: 'The sheets would overlap. Nest the parts again.' };
      // A bit the new material doesn't have falls back to the material's own choice.
      const ids = new Set(cmd.stock.material.tools.map((t) => t.id));
      const toolpaths = doc.toolpaths.map((t) =>
        ids.has(t.toolId) ? t : { ...t, toolId: bitFor(t.op, cmd.stock.material) },
      );
      return { ok: true, doc: { ...doc, stock, toolpaths } };
    }
    case 'clearStock':
      // Toolpaths stay in the job, uncut, until there is stock again.
      if (!doc.stock) return { ok: true, doc };
      if (doc.boards) return { ok: false, error: 'Remove one from the stock list instead' };
      return { ok: true, doc: { ...doc, stock: null } };
    case 'acceptToolpaths': {
      if (!doc.stock) return { ok: false, error: 'Set up stock first' };
      if (cmd.toolpaths.length === 0) return { ok: false, error: 'Nothing to accept' };
      let next = doc.nextId;
      const added: Toolpath[] = [];
      const keys = new Set(doc.toolpaths.filter((t) => !t.shapes).map((t) => t.key));
      for (const spec of cmd.toolpaths) {
        const err = checkToolpath(doc, spec);
        if (err) return { ok: false, error: err };
        if (keys.has(spec.key)) return { ok: false, error: `${spec.name} already has a toolpath` };
        keys.add(spec.key);
        added.push({ ...spec, id: `T${next++}` });
      }
      return { ok: true, doc: { ...doc, toolpaths: insertInOrder(doc.toolpaths, added), nextId: next } };
    }
    case 'addToolpath': {
      if (!doc.stock) return { ok: false, error: 'Set up stock first' };
      const err = checkToolpath(doc, cmd.toolpath);
      if (err) return { ok: false, error: err };
      if (!cmd.toolpath.name.trim()) return { ok: false, error: 'Name is empty' };
      const id = `T${doc.nextId}`;
      const t: Toolpath = { ...cmd.toolpath, name: cmd.toolpath.name.trim(), shapes: cmd.toolpath.shapes ?? [], id, key: id };
      return { ok: true, doc: { ...doc, toolpaths: insertInOrder(doc.toolpaths, [t]), nextId: doc.nextId + 1 } };
    }
    case 'saveToBit': {
      const t = doc.toolpaths.find((x) => x.id === cmd.id);
      if (!t || !doc.stock) return { ok: false, error: 'That toolpath is gone' };
      const m = doc.stock.material;
      const own: Record<string, number> = {};
      for (const k of CUT_KEYS) if (t[k] !== undefined) own[k] = cmd.numbers?.[k] ?? t[k]!;
      if (Object.keys(own).length === 0) return { ok: false, error: 'Nothing to save' };
      const err = checkCut(own);
      if (err) return { ok: false, error: err };
      const old = m.cuts.find((c) => c.toolId === t.toolId);
      // Every number the toolpath shows is kept, so starting values left as they were become the user's too.
      const start = m.tools.find((x) => x.id === t.toolId)?.start;
      const cuts = [...m.cuts.filter((c) => c.toolId !== t.toolId), { ...start, ...old, ...own, toolId: t.toolId }];
      const cleared = { ...t, exprs: patchExprs(t.exprs, Object.fromEntries(CUT_KEYS.map((k) => [k, undefined]))) };
      for (const k of CUT_KEYS) delete (cleared as Record<string, unknown>)[k];
      if (!cleared.exprs) delete cleared.exprs;
      return {
        ok: true,
        doc: { ...doc, stock: { ...doc.stock, material: { ...m, cuts } }, toolpaths: doc.toolpaths.map((x) => (x.id === t.id ? cleared : x)) },
      };
    }
    case 'updateToolpath': {
      const t = doc.toolpaths.find((x) => x.id === cmd.id);
      if (!t) return { ok: false, error: 'That toolpath is gone' };
      const err = checkToolpath(doc, cmd.patch);
      if (err) return { ok: false, error: err };
      const own = t.inlay ? INLAY_SETS.find((k) => k in cmd.patch) : 'inlay' in cmd.patch ? 'inlay' : undefined;
      if (own) return { ok: false, error: 'Change it in the inlay' };
      if (t.clears && cmd.patch.op !== undefined && cmd.patch.op !== t.op) return { ok: false, error: 'Clearing can’t be changed to another operation' };
      if (t.rest && cmd.patch.op !== undefined && cmd.patch.op !== t.op) return { ok: false, error: 'Rest machining can’t be changed to another operation' };
      const patch: Record<string, unknown> = { ...cmd.patch };
      if (patch.name !== undefined) patch.name = (patch.name as string).trim();
      const replaced: Record<string, undefined> = {};
      for (const k of Object.keys(t.exprs ?? {})) {
        const [finish] = k.split('.');
        const gone = finish === 'bottom' ? 'bottomFinish' in patch && !patch.bottomFinish : finish === 'side' ? 'sideFinish' in patch && !patch.sideFinish : k in patch;
        if (gone) replaced[k] = undefined;
      }
      patch.exprs = patchExprs(t.exprs, { ...replaced, ...cmd.patch.exprs });
      // A patch value of undefined means "follow the material again".
      const updated = { ...t, ...patch } as Toolpath;
      for (const k of Object.keys(patch)) if (patch[k] === undefined) delete (updated as unknown as Record<string, unknown>)[k];
      // Only a V-carve has clearing, and only a pocket has rest machining; both cut the same face.
      const list = doc.toolpaths.filter((x) => leaderOf(x) !== t.id || leads(updated, x)).map((x) => (x.id === t.id ? updated : leaderOf(x) === t.id ? onSide(x, updated.side) : x));
      // The order is the user's: changing the operation doesn't move it.
      return { ok: true, doc: { ...doc, toolpaths: list } };
    }
    case 'setClearing': {
      const at = doc.toolpaths.findIndex((x) => x.id === cmd.id);
      const t = doc.toolpaths[at];
      if (!t) return { ok: false, error: 'That toolpath is gone' };
      if (t.op !== 'vcarve') return { ok: false, error: 'Only a V-carve can be cleared with an end mill' };
      const old = clearingFor(doc.toolpaths, t.id);
      if (cmd.toolId === null) return { ok: true, doc: old ? { ...doc, toolpaths: doc.toolpaths.filter((x) => x.id !== old.id) } : doc };
      const err = checkToolpath(doc, { toolId: cmd.toolId });
      if (err) return { ok: false, error: err };
      if (old) return { ok: true, doc: { ...doc, toolpaths: doc.toolpaths.map((x) => (x.id === old.id ? { ...x, toolId: cmd.toolId! } : x)) } };
      const id = `T${doc.nextId}`;
      const added: Toolpath = { id, key: id, name: `${t.name} clearing`, op: 'pocket', toolId: cmd.toolId, direction: 'climb', tabs: 0, enabled: true, clears: t.id, ...(t.side ? { side: t.side } : {}) };
      return { ok: true, doc: { ...doc, toolpaths: [...doc.toolpaths.slice(0, at), added, ...doc.toolpaths.slice(at)], nextId: doc.nextId + 1 } };
    }
    case 'setRest': {
      const t = doc.toolpaths.find((x) => x.id === cmd.id);
      if (!t) return { ok: false, error: 'That toolpath is gone' };
      if (!takesRest(t)) return { ok: false, error: 'Only a pocket can have rest machining' };
      const old = restFor(doc.toolpaths, t.id);
      if (cmd.toolId === null) return { ok: true, doc: old ? { ...doc, toolpaths: doc.toolpaths.filter((x) => x.id !== old.id) } : doc };
      const err = checkToolpath(doc, { toolId: cmd.toolId });
      if (err) return { ok: false, error: err };
      if (old) return { ok: true, doc: { ...doc, toolpaths: doc.toolpaths.map((x) => (x.id === old.id ? { ...x, toolId: cmd.toolId! } : x)) } };
      const id = `T${doc.nextId}`;
      const added: Toolpath = {
        id,
        key: id,
        name: `${t.name} rest`,
        op: 'pocket',
        toolId: cmd.toolId,
        direction: t.direction,
        tabs: 0,
        enabled: true,
        rest: t.id,
        // The bigger bit's size is the rest toolpath's own from now on.
        ...(() => {
          const d = doc.stock?.material.tools.find((x) => x.id === t.toolId)?.diameter;
          return d ? { restFrom: d } : {};
        })(),
        ...(t.side ? { side: t.side } : {}),
        ...(t.plungeStraight ? { plungeStraight: true } : {}),
      };
      return { ok: true, doc: { ...doc, toolpaths: insertInOrder(doc.toolpaths, [added]), nextId: doc.nextId + 1 } };
    }
    case 'moveToolpath': {
      const from = doc.toolpaths.findIndex((t) => t.id === cmd.id);
      if (from < 0) return { ok: false, error: 'That toolpath is gone' };
      const to = Math.max(0, Math.min(doc.toolpaths.length - 1, Math.round(cmd.to)));
      if (to === from) return { ok: true, doc };
      const list = [...doc.toolpaths];
      const [t] = list.splice(from, 1);
      list.splice(to, 0, t!);
      return { ok: true, doc: { ...doc, toolpaths: list } };
    }
    case 'restoreToolpath': {
      if (cmd.toolpaths.some((t) => t.id !== cmd.id && leaderOf(t) !== cmd.id)) return { ok: false, error: 'Only that toolpath and those that follow it can be put back' };
      const mine = (t: Toolpath) => t.id === cmd.id || leaderOf(t) === cmd.id;
      const at = doc.toolpaths.findIndex(mine);
      const rest = doc.toolpaths.filter((t) => !mine(t));
      const where = at < 0 ? rest.length : doc.toolpaths.slice(0, at).filter((t) => !mine(t)).length;
      return { ok: true, doc: { ...doc, toolpaths: [...rest.slice(0, where), ...cmd.toolpaths, ...rest.slice(where)] } };
    }
    case 'deleteToolpath':
      if (!doc.toolpaths.some((t) => t.id === cmd.id)) return { ok: false, error: 'That toolpath is gone' };
      if (doc.toolpaths.some((t) => t.id === cmd.id && t.inlay)) return { ok: false, error: 'Delete the inlay instead' };
      return { ok: true, doc: { ...doc, toolpaths: doc.toolpaths.filter((t) => t.id !== cmd.id && leaderOf(t) !== cmd.id) } };
  }
}
