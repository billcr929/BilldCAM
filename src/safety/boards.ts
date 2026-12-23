// Made-up jobs with two boards: two random jobs put side by side in one file.
// Each board has to cut exactly like the job it came from.

import { applyCommand } from '../core/commands';
import { mapHoleKey } from '../core/keys';
import { openBoard } from '../core/boardCommands';
import type { BilldDocument, Board } from '../core/model';
import { moveBoardCommand } from '../cam/boards';
import { makeJob, type Job } from './jobs';

/** Give a job new ids, so it can share a file with another. */
function renumber<T>(value: T, by: number): T {
  const id = (s: string) => s.replace(/^([A-Z])(\d+)$/, (_, k: string, n: string) => `${k}${Number(n) + by}`);
  const shape = (s: string) => s.split(',').map(id).sort().join(',');
  const text = (s: string): string => {
    if (/^C\d+(,C\d+)*$/.test(s)) return shape(s);
    // Feature keys name the steps they came from (pocket:S3+S4:12.5), and a hole's also its shape (hole:S3:C5).
    if (s.includes(':')) return mapHoleKey(s, shape).replace(/S\d+/g, id);
    return id(s);
  };
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return text(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), walk(x)]));
    return v;
  };
  return walk(value) as T;
}

/** The first job's units are used for the whole file. */
export interface TwoBoards {
  /** The file, with the first board open. */
  readonly doc: BilldDocument;
  /** Each board as a job of its own, for `verify`. */
  readonly jobs: readonly [Job, Job];
  /** The jobs before they were put together, in the same units. */
  readonly alone: readonly [Job, Job];
}

export function twoBoards(seed: number): TwoBoards {
  const a = makeJob(seed);
  const made = makeJob(seed + 500000);
  const b: Job = { ...made, doc: { ...made.doc, units: a.doc.units } };
  const [first, second]: Board[] = [
    { id: 'B900001', name: 'First', setup: null },
    { id: 'B900002', name: 'Second', setup: null },
  ];
  // The second job moves aside as a board, then joins the first one's file.
  const by = 1000;
  const alone = { ...b.doc, boards: [second!] };
  const move = moveBoardCommand(alone, second!.id, by, 0);
  if (typeof move === 'string') throw new Error(move);
  const r = applyCommand(alone, move);
  if (!r.ok) throw new Error(r.error);
  const far = renumber({ ...r.doc, boards: undefined }, 100000);
  const doc: BilldDocument = {
    ...a.doc,
    layers: [...a.doc.layers, ...far.layers],
    sketch: { points: { ...a.doc.sketch.points, ...far.sketch.points }, curves: { ...a.doc.sketch.curves, ...far.sketch.curves } },
    steps: [...a.doc.steps, ...far.steps],
    boards: [first!, { ...second!, setup: { stock: far.stock!, toolpaths: far.toolpaths } }],
    nextId: 1000000,
  };
  const shift = (edge: (x: number, y: number) => number) => (x: number, y: number) => edge(x - by, y);
  const jobB: Job = {
    ...b,
    doc: openBoard(doc, second!.id),
    parts: b.parts.map((p) => ({ key: renumber(p.key, 100000), edge: shift(p.edge), outline: p.outline.map(([x, y]) => [x + by, y] as const) })) as Job['parts'],
    cuts: b.cuts.map((c) => ({ ...c, stepId: renumber(c.stepId, 100000), key: renumber(c.key, 100000), edge: shift(c.edge) })),
  };
  return { doc, jobs: [{ ...a, doc }, jobB], alone: [a, b] };
}
