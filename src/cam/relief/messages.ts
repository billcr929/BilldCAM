// What the app and its background worker say to each other. Moves travel as
// plain number arrays, which can be handed over without copying.

import type { MoveKind, Move } from '../moves';
import type { FaceJob } from '../export';
import type { PostDefinition } from '../post';
import type { SimGrid, SimHit } from '../sim';
import type { Mesh } from './drop';
import type { CarveOp, CarveProblem, CarveResult } from './job';
import type { Rect } from './heights';

const KINDS: readonly MoveKind[] = ['rapid', 'cut', 'plunge', 'ramp'];

export interface PackedMoves {
  readonly at: Float64Array;
  readonly kinds: Uint8Array;
  /** Absent when every move is roughing. */
  readonly stages?: Uint8Array;
  /** Own feed rates (NaN: the toolpath's); absent when none has one. */
  readonly feeds?: Float64Array;
}

/** What can be handed over without copying. */
export const buffersOf = (p: PackedMoves): ArrayBufferLike[] => [p.at.buffer, p.kinds.buffer, ...(p.stages ? [p.stages.buffer] : [])];

export function packMoves(moves: readonly Move[]): PackedMoves {
  const at = new Float64Array(moves.length * 3);
  const kinds = new Uint8Array(moves.length);
  moves.forEach((m, i) => {
    at[i * 3] = m.x;
    at[i * 3 + 1] = m.y;
    at[i * 3 + 2] = m.z;
    kinds[i] = KINDS.indexOf(m.kind);
  });
  const stages = moves.some((m) => m.stage) ? { stages: Uint8Array.from(moves, (m) => m.stage ?? 0) } : {};
  const feeds = moves.some((m) => m.feed !== undefined) ? { feeds: Float64Array.from(moves, (m) => m.feed ?? NaN) } : {};
  return { at, kinds, ...stages, ...feeds };
}

export function unpackMoves(p: PackedMoves): Move[] {
  const moves: Move[] = new Array(p.kinds.length);
  for (let i = 0; i < p.kinds.length; i++) {
    const [kind, x, y, z] = [KINDS[p.kinds[i]!]!, p.at[i * 3]!, p.at[i * 3 + 1]!, p.at[i * 3 + 2]!];
    const stage = p.stages?.[i];
    const feed = p.feeds?.[i];
    const m: Move = stage ? { kind, x, y, z, stage } : { kind, x, y, z };
    moves[i] = feed !== undefined && !Number.isNaN(feed) ? { ...m, feed } : m;
  }
  return moves;
}

export interface PackedResult extends PackedMoves {
  readonly problem: CarveProblem | null;
}

export const packResult = (r: CarveResult): PackedResult => ({ ...packMoves(r.moves), problem: r.problem });
export const unpackResult = (p: PackedResult): CarveResult => ({ moves: unpackMoves(p), problem: p.problem });

/** A job for the G-code writer, with each operation's moves beside it. */
export interface PackedJob {
  readonly face: FaceJob;
  readonly moves: readonly PackedMoves[];
}

export const packJob = (face: FaceJob): PackedJob => ({
  face: { ...face, job: { ...face.job, operations: face.job.operations.map((o) => ({ ...o, moves: [] })) } },
  moves: face.job.operations.map((o) => packMoves(o.moves)),
});
export const unpackJob = ({ face, moves }: PackedJob): FaceJob => ({ ...face, job: { ...face.job, operations: face.job.operations.map((o, i) => ({ ...o, moves: unpackMoves(moves[i]!) })) } });

export type ToWorker =
  | {
      readonly kind: 'carve';
      readonly stock: Rect & { readonly bottom: number; readonly top: number; readonly safe: number };
      readonly meshes: readonly Mesh[];
      readonly ops: readonly CarveOp[];
      readonly known: readonly (readonly [string, PackedResult])[];
    }
  | { readonly kind: 'stl'; readonly data: ArrayBuffer }
  | { readonly kind: 'simulate'; readonly grid: SimGrid; readonly jobs: readonly PackedJob[]; readonly machine: PostDefinition; readonly zero: { x: number; y: number; z: number } };

export type FromWorker =
  | { readonly kind: 'progress'; readonly key: string; readonly done: number }
  | { readonly kind: 'carved'; readonly key: string; readonly result: PackedResult }
  | { readonly kind: 'finished' }
  | { readonly kind: 'stl'; readonly mesh: Mesh; readonly notes: readonly string[] }
  | { readonly kind: 'simulated'; readonly grid: SimGrid; readonly hits: readonly SimHit[] }
  | { readonly kind: 'failed'; readonly text: string };
