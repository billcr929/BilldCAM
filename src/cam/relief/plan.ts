// The job's 3D toolpaths, from the document to what job.ts works out.

import type { BilldDocument, Material, Relief, Tool, Toolpath } from '../../core/model';
import { isReliefOp } from '../../core/camCommands';
import { wrongFor3d } from '../../core/bits';
import { evalLength, type NameLookup } from '../../core/expr';
import { formatLength } from '../../core/units';
import type { ResolvedCut } from '../plan';
import type { StockBox } from '../stock';
import { carve, type CarveOp, type CarveProblem, type CarveResult } from './job';
import { meshOf, placeMesh } from './place';

/** The job's 3D cutting, with the models still as the document holds them. */
export interface CarveRequest {
  readonly stock: StockBox;
  readonly reliefs: readonly Relief[];
  /** Model height of each model's highest point. */
  readonly tops: readonly number[];
  readonly ops: readonly CarveOp[];
}

/** Gives each operation's result, or null while it is still being worked out. */
export type Carver = (r: CarveRequest) => (CarveResult | null)[];

export const PENDING = 'Still being calculated';

/** Numbers for meshes, so a long text never has to be compared. */
const meshIds = new WeakMap<Relief['mesh'], number>();
let nextMesh = 1;
export function meshId(r: Relief): number {
  let id = meshIds.get(r.mesh);
  if (!id) meshIds.set(r.mesh, (id = nextMesh++));
  return id;
}

/** When a model's triangles can't be read, nothing is carved: the bit could run into it. */
export function damaged(r: CarveRequest): CarveResult[] | null {
  const bad = r.reliefs.find((x) => !meshOf(x));
  return bad ? r.ops.map(() => ({ moves: [], problem: { kind: 'text', text: `The 3D model ${bad.name} is damaged` } })) : null;
}

/** Works everything out on the spot. Keeps the last few results. */
export const carveNow: Carver = (() => {
  const kept = new Map<string, CarveResult>();
  return (r: CarveRequest) => {
    const out = r.ops.every((o) => kept.has(o.key))
      ? r.ops.map((o) => kept.get(o.key)!)
      : damaged(r) ?? carve({ stock: r.stock, meshes: r.reliefs.map((x, i) => placeMesh(x, meshOf(x)!, r.tops[i]!)), ops: r.ops }, kept);
    r.ops.forEach((o, i) => {
      kept.delete(o.key);
      kept.set(o.key, out[i]!);
    });
    for (const k of [...kept.keys()].slice(0, Math.max(0, kept.size - 12))) kept.delete(k);
    return out;
  };
})();

export interface CarveRow {
  readonly tool: Tool | null;
  readonly cut: ResolvedCut | null;
  readonly result: CarveResult | null;
  readonly error: string | null;
  /** mm below the stock top. */
  readonly depth: number | null;
}

function problemText(p: CarveProblem, tool: Tool, units: BilldDocument['units']): string {
  if (p.kind === 'text') return p.text;
  // Rounded up, so the size asked for is always enough.
  const need = formatLength(Math.ceil(p.need / 0.5) * 0.5, units);
  return p.kind === 'stickOut' ? `The collet nut would hit the wood. ${tool.name} has to stick out ${need}` : `The shank would hit the wood. ${tool.name} needs a cutting length of ${need}`;
}

/** Every 3D toolpath that is turned on, worked out in cutting order; by toolpath id. */
export function planCarving(doc: BilldDocument, stock: StockBox, m: Material, values: NameLookup, resolve: (t: Toolpath) => { tool: Tool; cut: ResolvedCut } | string, carver: Carver): Map<string, CarveRow> {
  const rows = new Map<string, CarveRow>();
  const reliefs = doc.reliefs ?? [];
  const tops = reliefs.map((r) => stock.top - r.depth);
  const ops: CarveOp[] = [];
  const live: { t: Toolpath; tool: Tool; cut: ResolvedCut; depth: number }[] = [];
  const place = JSON.stringify([stock, reliefs.map(({ mesh: _m, name: _n, visible: _v, ...r }) => (void [_m, _n, _v], r)), reliefs.map(meshId)]);
  let chain = '';
  for (const t of doc.toolpaths) {
    if (!t.enabled || !isReliefOp(t.op)) continue;
    const fail = (error: string, tool: Tool | null = null) => rows.set(t.id, { tool, cut: null, result: null, error, depth: null });
    const at = reliefs.findIndex((r) => r.id === t.carve?.relief);
    if (!t.carve || at < 0) {
      fail('The 3D model it carved is gone');
      continue;
    }
    const tool = m.tools.find((x) => x.id === t.toolId);
    if (!tool) {
      fail('Its bit is not in the material’s list');
      continue;
    }
    const got = wrongFor3d(tool, t.op) ?? resolve(t);
    if (typeof got === 'string') {
      fail(got, tool);
      continue;
    }
    if (t.op === 'relief3dRough' && t.carve.leave === undefined) {
      fail('Enter the material to leave', tool);
      continue;
    }
    const relief = reliefs[at]!;
    let deepest = relief.depth + relief.size[2];
    let limit = t.cutDepth;
    if (t.cutDepthExpr !== undefined) {
      const v = evalLength(t.cutDepthExpr, t.cutDepthUnits ?? doc.units, values);
      if (typeof v === 'string' || v <= 0) {
        fail(`Max depth: ${typeof v === 'string' ? v : 'must be more than zero'}`, tool);
        continue;
      }
      limit = v;
    }
    if (limit !== undefined) deepest = Math.min(deepest, limit);
    if (deepest <= relief.depth + 1e-6) {
      fail('Max depth is above the 3D model', tool);
      continue;
    }
    const { cut } = got;
    // On a tapered ball nose the ball does the finishing, so its stepover is measured on the ball.
    const width = tool.type === 'taperball' ? tool.tip! : tool.diameter;
    const op: Omit<CarveOp, 'key'> = {
      kind: t.op === 'relief3dRough' ? 'rough' : 'finish',
      mesh: at,
      area: t.carve.area,
      floor: stock.top - deepest,
      bit: {
        type: tool.type as CarveOp['bit']['type'],
        diameter: tool.diameter,
        ...(tool.type === 'taperball' ? { tip: tool.tip, taper: tool.taper } : {}),
        cutLength: tool.cutLength!,
        shank: tool.shank!,
        stickOut: tool.stickOut!,
        nut: tool.nut!,
      },
      stepover: cut.stepover * width,
      stepdown: cut.stepdown,
      leave: t.carve.leave ?? 0,
      climb: t.direction === 'climb',
      ramp: t.plungeStraight ? null : t.rampAngle === undefined ? {} : { angle: t.rampAngle },
      angle: t.carve.angle ?? 0,
      cross: t.carve.cross === true,
    };
    // What an operation cuts depends on the wood the ones before it left.
    chain = hash(chain + JSON.stringify(op) + place);
    ops.push({ ...op, key: chain });
    live.push({ t, tool, cut, depth: deepest });
  }
  if (ops.length === 0) return rows;
  const results = carver({ stock, reliefs, tops, ops });
  live.forEach(({ t, tool, cut, depth }, i) => {
    const result = results[i]!;
    rows.set(t.id, { tool, cut, depth, result, error: !result ? PENDING : result.problem ? problemText(result.problem, tool, doc.units) : null });
  });
  return rows;
}

/** Two independent 32-bit hashes, as text. */
function hash(s: string): string {
  let a = 0x811c9dc5;
  let b = 5381;
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 0x01000193);
    b = (Math.imul(b, 33) + s.charCodeAt(i)) | 0;
  }
  return `${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}-${s.length}`;
}
