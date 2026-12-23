// What the app and its background worker say to each other. Moves travel as
// plain number arrays, which can be handed over without copying.

import type { MoveKind, Move } from '../moves';
import type { SimGrid, SimHit, SimProgram } from '../sim';
import type { Mesh } from './drop';
import type { CarveOp, CarveProblem, CarveResult } from './job';
import type { Rect } from './heights';

const KINDS: readonly MoveKind[] = ['rapid', 'cut', 'plunge', 'ramp'];

export interface PackedResult {
  readonly at: Float64Array;
  readonly kinds: Uint8Array;
  readonly problem: CarveProblem | null;
}

export function packResult(r: CarveResult): PackedResult {
  const at = new Float64Array(r.moves.length * 3);
  const kinds = new Uint8Array(r.moves.length);
  r.moves.forEach((m, i) => {
    at[i * 3] = m.x;
    at[i * 3 + 1] = m.y;
    at[i * 3 + 2] = m.z;
    kinds[i] = KINDS.indexOf(m.kind);
  });
  return { at, kinds, problem: r.problem };
}

export function unpackResult(p: PackedResult): CarveResult {
  const moves: Move[] = new Array(p.kinds.length);
  for (let i = 0; i < p.kinds.length; i++) moves[i] = { kind: KINDS[p.kinds[i]!]!, x: p.at[i * 3]!, y: p.at[i * 3 + 1]!, z: p.at[i * 3 + 2]! };
  return { moves, problem: p.problem };
}

export type ToWorker =
  | {
      readonly kind: 'carve';
      readonly stock: Rect & { readonly bottom: number; readonly top: number; readonly safe: number };
      readonly meshes: readonly Mesh[];
      readonly ops: readonly CarveOp[];
      readonly known: readonly (readonly [string, PackedResult])[];
    }
  | { readonly kind: 'stl'; readonly data: ArrayBuffer }
  | { readonly kind: 'simulate'; readonly grid: SimGrid; readonly programs: readonly SimProgram[]; readonly zero: { x: number; y: number; z: number } };

export type FromWorker =
  | { readonly kind: 'progress'; readonly key: string; readonly done: number }
  | { readonly kind: 'carved'; readonly key: string; readonly result: PackedResult }
  | { readonly kind: 'finished' }
  | { readonly kind: 'stl'; readonly mesh: Mesh; readonly notes: readonly string[] }
  | { readonly kind: 'simulated'; readonly grid: SimGrid; readonly hits: readonly SimHit[] }
  | { readonly kind: 'failed'; readonly text: string };
