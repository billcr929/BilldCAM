// What the app and its planning worker say to each other, and how a plan is
// packed for the trip: moves and areas go as plain number arrays, and only when
// the app doesn't have them from the plan before.

import type { Paths64 } from 'clipper2-ts';
import type { BilldDocument } from '../../core/model';
import { camModel, type CamFeature } from '../recognize';
import { camValues, type CamPlan, type PlannedRow } from '../plan';
import { modelOnBoard } from '../boards';
import type { FileMode, GcodeFile, PostDefinition } from '../post';
import type { Move } from '../moves';
import { buffersOf, packMoves, unpackMoves, type PackedMoves } from '../relief/messages';
import type { Patch } from './patch';

/** Which G-code files to make. */
export interface FilesAsked {
  /** One name for every board, or null for the open one only. */
  readonly every: string | null;
  readonly programName: string;
  readonly mode: FileMode;
  readonly machine: PostDefinition;
  /** Only these toolpaths (ids), of those ticked; absent: every ticked one. */
  readonly only?: readonly string[];
}

export type ToPlanner =
  /** The job as it is now. Every other question is about the last one of these. */
  | { readonly kind: 'job'; readonly seq: number; readonly patch: Patch }
  | { readonly kind: 'files'; readonly id: number; readonly ask: FilesAsked }
  /** Can this inlay be cut? `patch` makes the job with the inlay in it from the last one sent. */
  | { readonly kind: 'inlay'; readonly id: number; readonly patch: Patch; readonly inlay: string }
  | { readonly kind: 'cancel' };

export type FromPlanner =
  | { readonly kind: 'at'; readonly seq: number; readonly at: number; readonly of: number }
  | { readonly kind: 'survey'; readonly seq: number; readonly plan: PackedPlan }
  | { readonly kind: 'plan'; readonly seq: number; readonly plan: PackedPlan }
  /** How far along the 3D toolpath being worked out is, 0 to 1. */
  | { readonly kind: 'carving'; readonly done: number }
  | { readonly kind: 'files'; readonly id: number; readonly files: readonly GcodeFile[] | string }
  | { readonly kind: 'inlay'; readonly id: number; readonly problem: string | null }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'failed'; readonly text: string };

interface PackedPaths {
  readonly counts: Uint32Array;
  readonly at: Float64Array;
}

function packPaths(p: Paths64): PackedPaths {
  const at = new Float64Array(2 * p.reduce((n, path) => n + path.length, 0));
  let k = 0;
  for (const path of p)
    for (const q of path) {
      at[k++] = q.x;
      at[k++] = q.y;
    }
  return { counts: Uint32Array.from(p, (path) => path.length), at };
}

function unpackPaths({ counts, at }: PackedPaths): Paths64 {
  let k = 0;
  return Array.from(counts, (n) => Array.from({ length: n }, () => ({ x: at[k++]!, y: at[k++]! })));
}

type PackedFeature = Omit<CamFeature, 'region'> & { readonly area: number };

interface PackedRow {
  /** Everything the row says that is small; the big and shared parts are below. */
  readonly rest: Omit<PlannedRow, 'feature' | 'toolpath' | 'spec' | 'moves' | 'region'>;
  readonly feature: PackedFeature | null;
  /** Null for a suggestion. */
  readonly toolpath: string | null;
  /** Null when it is the toolpath as it stands in the job. */
  readonly spec: PlannedRow['spec'] | null;
  readonly moves: number;
  readonly area: number | null;
}

export interface PackedPlan {
  /** Only the survey: the moves and areas of the plan before are still wanted. */
  readonly early: boolean;
  readonly rest: Omit<CamPlan, 'features' | 'rows' | 'proposals' | 'uncut' | 'values'>;
  readonly features: readonly PackedFeature[];
  readonly rows: readonly PackedRow[];
  readonly proposals: readonly PackedRow[];
  /** Step ids. */
  readonly uncut: readonly string[];
  /** Moves and areas the other side doesn't have yet, by number. */
  readonly moves: readonly (readonly [number, PackedMoves])[];
  readonly areas: readonly (readonly [number, PackedPaths])[];
}

/** The worker's side. It knows what the app still has: the last plan's moves and areas. */
export class PlanPacker {
  private readonly numbers = new WeakMap<object, number>();
  private next = 0;
  private there = new Set<number>();

  /** `hand`: buffers to pass over without copying. */
  pack(plan: CamPlan, early = false): { plan: PackedPlan; hand: Transferable[] } {
    const now = new Set<number>();
    const moves: [number, PackedMoves][] = [];
    const areas: [number, PackedPaths][] = [];
    const hand: Transferable[] = [];
    /** Its number, and whether it has to go along. */
    const number = (o: object): [number, boolean] => {
      let n = this.numbers.get(o);
      if (n === undefined) this.numbers.set(o, (n = this.next++));
      const send = !now.has(n) && !this.there.has(n);
      now.add(n);
      return [n, send];
    };
    const area = (p: Paths64) => {
      const [n, send] = number(p);
      if (send) {
        const packed = packPaths(p);
        areas.push([n, packed]);
        hand.push(packed.at.buffer, packed.counts.buffer);
      }
      return n;
    };
    const done = new Map<CamFeature, PackedFeature>();
    const feature = (f: CamFeature) => {
      let p = done.get(f);
      if (!p) {
        const { region, ...rest } = f;
        done.set(f, (p = { ...rest, area: area(region) }));
      }
      return p;
    };
    const row = ({ feature: f, toolpath, spec, moves: list, region, ...rest }: PlannedRow): PackedRow => {
      const [n, send] = number(list);
      if (send) {
        const packed = packMoves(list);
        moves.push([n, packed]);
        hand.push(...buffersOf(packed));
      }
      return { rest, feature: f && feature(f), toolpath: toolpath?.id ?? null, spec: spec === toolpath ? null : spec, moves: n, area: region ? area(region) : null };
    };
    const { features, rows, proposals, uncut, values: _values, ...rest } = plan;
    void _values;
    const out: PackedPlan = { early, rest, features: features.map(feature), rows: rows.map(row), proposals: proposals.map(row), uncut: uncut.map((s) => s.id), moves, areas };
    this.there = early ? new Set([...this.there, ...now]) : now;
    return { plan: out, hand };
  }
}

/** The app's side. Moves that didn't change stay the same list, so nothing drawn from them has to be made again. */
export class PlanUnpacker {
  private moves = new Map<number, readonly Move[]>();
  private areas = new Map<number, Paths64>();

  /** `doc` is the job the plan was made for. */
  unpack(p: PackedPlan, doc: BilldDocument): CamPlan {
    const lists = new Map([...this.moves, ...p.moves.map(([n, m]) => [n, unpackMoves(m)] as const)]);
    const regions = new Map([...this.areas, ...p.areas.map(([n, a]) => [n, unpackPaths(a)] as const)]);
    this.moves = p.early ? lists : new Map();
    this.areas = p.early ? regions : new Map();
    const area = (n: number) => {
      const a = regions.get(n)!;
      this.areas.set(n, a);
      return a;
    };
    const done = new Map<PackedFeature, CamFeature>();
    const feature = (f: PackedFeature) => {
      let r = done.get(f);
      if (!r) {
        const { area: n, ...rest } = f;
        done.set(f, (r = { ...rest, region: area(n) }));
      }
      return r;
    };
    const toolpaths = new Map(doc.toolpaths.map((t) => [t.id, t]));
    const row = (r: PackedRow): PlannedRow => {
      const toolpath = r.toolpath === null ? null : toolpaths.get(r.toolpath)!;
      const moves = lists.get(r.moves)!;
      this.moves.set(r.moves, moves);
      return { ...r.rest, feature: r.feature && feature(r.feature), toolpath, spec: r.spec ?? toolpath!, moves, ...(r.area === null ? {} : { region: area(r.area) }) };
    };
    const { stock } = p.rest;
    // Most plans are never asked for a named value.
    let values: CamPlan['values'] | null = null;
    return {
      ...p.rest,
      features: p.features.map(feature),
      rows: p.rows.map(row),
      proposals: p.proposals.map(row),
      uncut: p.uncut.map((id) => doc.steps.find((s) => s.id === id)!),
      values: (name) => (values ??= camValues(doc, modelOnBoard(doc, camModel(doc)), typeof stock === 'string' ? null : stock))(name),
    };
  }
}
