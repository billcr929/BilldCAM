// What the app and its background worker say to each other. Moves travel as
// plain number arrays, which can be handed over without copying.

import type { MoveKind, Move } from '../moves';
import type { PostDefinition, PostJob } from '../post';
import type { SimGrid, SimHit } from '../sim';
import type { Mesh } from './drop';
import type { CarveOp, CarveProblem, CarveResult } from './job';
import type { Rect } from './heights';

const KINDS: readonly MoveKind[] = ['rapid', 'cut', 'plunge', 'ramp'];

export interface PackedMoves {
  readonly at: Float64Array;
  readonly kinds: Uint8Array;
}

export function packMoves(moves: readonly Move[]): PackedMoves {
  const at = new Float64Array(moves.length * 3);
  const kinds = new Uint8Array(moves.length);
  moves.forEach((m, i) => {
    at[i * 3] = m.x;
    at[i * 3 + 1] = m.y;
    at[i * 3 + 2] = m.z;
    kinds[i] = KINDS.indexOf(m.kind);
  });
  return { at, kinds };
}

export function unpackMoves(p: PackedMoves): Move[] {
  const moves: Move[] = new Array(p.kinds.length);
  for (let i = 0; i < p.kinds.length; i++) moves[i] = { kind: KINDS[p.kinds[i]!]!, x: p.at[i * 3]!, y: p.at[i * 3 + 1]!, z: p.at[i * 3 + 2]! };
  return moves;
}

export interface PackedResult extends PackedMoves {
  readonly problem: CarveProblem | null;
}

export const packResult = (r: CarveResult): PackedResult => ({ ...packMoves(r.moves), problem: r.problem });
export const unpackResult = (p: PackedResult): CarveResult => ({ moves: unpackMoves(p), problem: p.problem });

/** A job for the G-code writer, with each operation's moves beside it. */
export interface PackedJob {
  readonly job: PostJob;
  readonly moves: readonly PackedMoves[];
}

export const packJob = (job: PostJob): PackedJob => ({
  job: { ...job, operations: job.operations.map((o) => ({ ...o, moves: [] })) },
  moves: job.operations.map((o) => packMoves(o.moves)),
});
export const unpackJob = ({ job, moves }: PackedJob): PostJob => ({ ...job, operations: job.operations.map((o, i) => ({ ...o, moves: unpackMoves(moves[i]!) })) });

export type ToWorker =
  | {
      readonly kind: 'carve';
      readonly stock: Rect & { readonly bottom: number; readonly top: number; readonly safe: number };
      readonly meshes: readonly Mesh[];
      readonly ops: readonly CarveOp[];
      readonly known: readonly (readonly [string, PackedResult])[];
    }
  | { readonly kind: 'stl'; readonly data: ArrayBuffer }
  | { readonly kind: 'simulate'; readonly grid: SimGrid; readonly job: PackedJob | null; readonly machine: PostDefinition; readonly zero: { x: number; y: number; z: number } };

export type FromWorker =
  | { readonly kind: 'progress'; readonly key: string; readonly done: number }
  | { readonly kind: 'carved'; readonly key: string; readonly result: PackedResult }
  | { readonly kind: 'finished' }
  | { readonly kind: 'stl'; readonly mesh: Mesh; readonly notes: readonly string[] }
  | { readonly kind: 'simulated'; readonly grid: SimGrid; readonly hits: readonly SimHit[] }
  | { readonly kind: 'failed'; readonly text: string };
