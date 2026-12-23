// Works out all the 3D toolpaths of a job, in cutting order. Slow for big
// models, so the app runs it in the background (worker.ts, runner.ts); the
// tests call it directly. No document in here, only what the cutting needs.

import type { Move } from '../moves';
import type { Ramp } from '../ramp';
import { Cutter } from './cutter';
import { joinMeshes, meshBounds, type Mesh } from './drop';
import { finishMoves } from './finish';
import { cutAlong, makeGrid, type HeightGrid, type Rect } from './heights';
import { reachFor, type BitBody, type Reach } from './reach';
import { cellFor, roughMoves, type CarveArea } from './rough';

export interface CarveOp {
  /** Changes whenever anything that affects the result does. */
  readonly key: string;
  readonly kind: 'rough' | 'finish';
  /** Which of the job's meshes it carves. */
  readonly mesh: number;
  readonly area: 'outline' | 'box';
  /** Model height it may go down to. */
  readonly floor: number;
  readonly bit: BitBody & { readonly type: 'flat' | 'ball' | 'taperball'; readonly tip?: number; readonly taper?: number };
  /** mm */
  readonly stepover: number;
  readonly stepdown: number;
  readonly leave: number;
  readonly climb: boolean;
  readonly ramp: Ramp | null;
  readonly angle: number;
  readonly cross: boolean;
}

export interface CarveJob {
  readonly stock: Rect & { readonly bottom: number; readonly top: number; readonly safe: number };
  readonly meshes: readonly Mesh[];
  readonly ops: readonly CarveOp[];
}

export type CarveProblem =
  | { readonly kind: 'text'; readonly text: string }
  /** The cutting edge or the stick-out is too short; `need` mm would do. */
  | { readonly kind: 'cutLength' | 'stickOut'; readonly need: number };

export interface CarveResult {
  readonly moves: readonly Move[];
  readonly problem: CarveProblem | null;
}

const text = (t: string): CarveResult => ({ moves: [], problem: { kind: 'text', text: t } });

/** Lower the wood along some moves. */
export function cutMoves(wood: HeightGrid, moves: readonly Move[], cutter: Cutter) {
  for (let i = 1; i < moves.length; i++) {
    const [p, q] = [moves[i - 1]!, moves[i]!];
    if (q.kind !== 'rapid') cutAlong(wood, [p.x, p.y, p.z], [q.x, q.y, q.z], cutter);
  }
}

/**
 * Every operation's moves. `known` holds results from before, by key; they are
 * used again as they are. `done` gets each result as it is ready.
 */
export function carve(job: CarveJob, known: ReadonlyMap<string, CarveResult> = new Map(), done?: (op: CarveOp, r: CarveResult) => void, progress?: (op: CarveOp, f: number) => void): CarveResult[] {
  const { stock, ops } = job;
  const all = job.meshes.length ? joinMeshes(job.meshes) : null;
  const finest = Math.min(...ops.map((o) => (o.kind === 'finish' ? (o.bit.tip ?? o.bit.diameter) / 2 : o.bit.diameter / 2)));
  const wood = makeGrid(stock, cellFor(stock, Math.max(0.08, Math.min(0.15, finest / 10)), 4e6), stock.top);
  return ops.map((op, i) => {
    const cutter = new Cutter(op.bit.diameter / 2, op.bit.type === 'flat' ? 0 : op.bit.type === 'ball' ? op.bit.diameter / 2 : op.bit.tip! / 2, op.bit.taper);
    const last = !ops.slice(i + 1).some((o) => !known.has(o.key));
    let r = known.get(op.key);
    if (r) {
      if (!last) cutMoves(wood, r.moves, cutter);
      return r;
    }
    r = one(op, cutter);
    done?.(op, r);
    return r;

    function one(op: CarveOp, cutter: Cutter): CarveResult {
      const own = job.meshes[op.mesh]!;
      const b = meshBounds(own);
      if (b.maxX <= stock.minX || b.minX >= stock.maxX || b.maxY <= stock.minY || b.minY >= stock.maxY) return text('The 3D model is not on the stock');
      if (op.floor < stock.bottom + 1e-3) return text('It would cut through the stock and free the part. Set a max depth or use thicker stock');
      const area: CarveArea = { own, all: all!, area: op.area, top: stock.top, floor: op.floor, safe: stock.safe };
      const need: Reach = { cutLength: 0, stickOut: 0 };
      let moves: readonly Move[];
      if (op.kind === 'rough') {
        const res = roughMoves(area, { r: cutter.r, stepover: op.stepover, stepdown: op.stepdown, leave: op.leave, climb: op.climb, ramp: op.ramp }, (part, z) => {
          reachFor(part, wood, op.bit, need);
          cutMoves(wood, part, cutter);
          progress?.(op, (stock.top - z) / (stock.top - op.floor));
        });
        if (typeof res === 'string') return text(res);
        moves = res.moves;
      } else {
        const before: HeightGrid = { ...wood, h: wood.h.slice() };
        const res = finishMoves(area, { cutter, stepover: op.stepover, stepdown: op.stepdown, angle: op.angle, cross: op.cross }, wood, (f) => progress?.(op, f));
        if (typeof res === 'string') return text(res);
        moves = res.moves;
        reachFor(moves, before, op.bit, need);
        if (!last) cutMoves(wood, moves, cutter);
      }
      if (need.stickOut > op.bit.stickOut + 1e-6) return { moves: [], problem: { kind: 'stickOut', need: need.stickOut } };
      if (need.cutLength > op.bit.cutLength + 1e-6) return { moves: [], problem: { kind: 'cutLength', need: need.cutLength } };
      return { moves, problem: null };
    }
  });
}
