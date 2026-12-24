// The background planner gives the same plans as working them out on the spot,
// always for the last edit, and can be stopped.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyCommand, type Command } from '../../core/commands';
import type { BilldDocument } from '../../core/model';
import { DocumentStore } from '../../core/store';
import { makeJob } from '../../safety/jobs';
import { makeRestJob } from '../../safety/rest';
import { makeTiledJob } from '../../safety/tiles';
import { exportGcode } from '../export';
import { planCam, type CamPlan } from '../plan';
import { MACH3 } from '../post';
import { carveNow } from '../relief/plan';
import { PlanHost } from './host';
import type { FromPlanner, ToPlanner } from './messages';
import { diff, patched } from './patch';
import { Planner, type Connect } from './planner';

/** A worker in this thread: everything said is copied, as it is between real ones, and takes a turn to arrive. */
function near(): { connect: Connect; said: ToPlanner['kind'][]; opened: number; hold: (on: boolean) => void } {
  const said: ToPlanner['kind'][] = [];
  let held: (() => void)[] | null = null;
  const line = {
    said,
    opened: 0,
    /** Keep the worker from hearing anything, as if in the middle of something long. */
    hold: (on: boolean) => {
      const late = held ?? [];
      held = on ? [] : null;
      if (!on) late.forEach((go) => go());
    },
    connect: ((hear) => {
      line.opened++;
      let open = true;
      const host = new PlanHost(
        (m: FromPlanner, hand = []) => {
          const copy = structuredClone(m, { transfer: hand });
          setTimeout(() => open && hear(copy), 0);
        },
        () => ({ carver: carveNow, atOnce: carveNow, halt: () => {} }),
      );
      return {
        send: (m) => {
          said.push(m.kind);
          const copy = structuredClone(m);
          const go = () => open && host.hear(copy);
          if (held) held.push(go);
          else setTimeout(go, 0);
        },
        close: () => void (open = false),
      };
    }) satisfies Connect,
  };
  return line;
}

const run = (doc: BilldDocument, cmd: Command) => {
  const r = applyCommand(doc, cmd);
  if (!r.ok) throw new Error(r.error);
  return new DocumentStore(r.doc).getDocument();
};

/** A plan without its function, which can't be compared. */
const flat = ({ values, ...p }: CamPlan) => ({ ...p, thickness: values('stock.thickness') });

afterEach(() => vi.useRealTimers());

describe('a patch', () => {
  it('puts the new version together, keeping what is the same and the order of the keys', () => {
    const same = { deep: [1, 2] };
    const old = { a: 1, b: same, c: [1, { x: 1 }, 3], gone: true };
    const now = { c: [1, { x: 2 }, 3, 4], b: same, a: 1, new: undefined, z: new Float32Array([1, 2]) };
    const got = patched(old, structuredClone(diff(old, now))) as typeof now;
    expect(got).toEqual(now);
    expect(Object.keys(got)).toEqual(Object.keys(now));
    expect(got.b).toBe(same);
    expect(diff(old, old)).toBe(0);
  });

  it('gives a list for a list, also when it gets shorter or turns into something else', () => {
    for (const [a, b] of [[[1, 2, 3], [1]], [[], [{}]], [{ a: [] }, { a: {} }], [null, { a: 1 }], [{ a: 1 }, null]]) expect(patched(a, diff(a, b))).toEqual(b);
  });
});

describe('the background planner', () => {
  it('gives the plan and the G-code that working it out on the spot gives', async () => {
    const line = near();
    const planner = new Planner(line.connect);
    const jobs = [5001, 5002, 5003, 5004].map((s) => makeJob(s));
    // Finish passes, rest machining, and files for each tile of a long board.
    const tiled = [5001, 5002, 5003].flatMap((s) => makeTiledJob(s) ?? []);
    expect(tiled.flatMap((j) => planCam(j.doc).rows.flatMap((r) => r.moves)).some((m) => m.stage)).toBe(true);
    for (const [seed, job] of [...jobs, ...tiled, makeRestJob(5001), makeRestJob(5002)].entries()) {
      const doc = new DocumentStore(job.doc).getDocument();
      planner.want(doc, seed);
      const plan = (await planner.current())!;
      const own = planCam(doc);
      expect(flat(plan)).toEqual(flat(own));
      expect(plan.rows.map((r) => r.toolpath)).toEqual(doc.toolpaths);
      expect(await planner.files({ every: null, programName: 'job', mode: 'perBit', machine: MACH3 })).toEqual(exportGcode(doc, own, 'job', 'perBit'));
    }
    expect(line.opened).toBe(1);
    planner.close();
  });

  it('answers for the last edit only, and keeps the moves that didn’t change', async () => {
    const planner = new Planner(near().connect);
    const doc = new DocumentStore(makeJob(5001).doc).getDocument();
    planner.want(doc);
    const first = (await planner.current())!;
    const id = doc.toolpaths[0]!.id;
    let now = doc;
    for (const feed of [1000, 1100, 1200]) planner.want((now = run(now, { type: 'updateToolpath', id, patch: { feed } })));
    // The list is up to date at once; the moves follow.
    expect(planner.state()).toMatchObject({ status: 'busy' });
    expect(planner.state().plan!.rows[0]!.toolpath!.feed).toBe(1200);
    const plan = (await planner.current())!;
    expect(plan.rows[0]!.cut!.feed).toBe(1200);
    expect(planner.state()).toMatchObject({ status: 'ready', plan });
    expect(plan.rows.map((r) => r.moves)).toEqual(first.rows.map((r) => r.moves));
    planner.close();
  });

  it('lists added and deleted toolpaths at once, and nothing of the job before when another is opened', async () => {
    const planner = new Planner(near().connect);
    const doc = new DocumentStore(makeJob(5001).doc).getDocument();
    planner.want(doc, 1);
    await planner.current();
    const less = run(doc, { type: 'deleteToolpath', id: doc.toolpaths[0]!.id });
    planner.want(less, 1);
    expect(planner.state().plan!.rows.map((r) => r.toolpath)).toEqual(less.toolpaths);
    planner.want(new DocumentStore(makeJob(5002).doc).getDocument(), 2);
    expect(planner.state().plan).toBeNull();
    planner.close();
  });

  it('stops when cancelled, shows no old toolpaths, and starts again when asked', async () => {
    const line = near();
    const planner = new Planner(line.connect);
    const doc = new DocumentStore(makeJob(5001).doc).getDocument();
    planner.want(doc);
    const waiting = planner.current();
    planner.cancel();
    expect(await waiting).toBeNull();
    expect(planner.state().status).toBe('stopped');
    expect(planner.state().plan?.rows.every((r) => r.moves.length === 0) ?? true).toBe(true);
    planner.resume();
    expect(flat((await planner.current())!)).toEqual(flat(planCam(doc)));
    expect(planner.state().status).toBe('ready');
    planner.close();
  });

  it('ends a worker that doesn’t listen, and goes on with a new one', async () => {
    const line = near();
    const planner = new Planner(line.connect);
    const doc = new DocumentStore(makeJob(5001).doc).getDocument();
    planner.want(doc);
    line.hold(true);
    planner.cancel();
    await new Promise((go) => setTimeout(go, 1100));
    line.hold(false);
    planner.resume();
    expect(flat((await planner.current())!)).toEqual(flat(planCam(doc)));
    expect(line.opened).toBe(2);
    planner.close();
  });

  it('says why when the worker breaks down, and tries again when asked', async () => {
    const line = near();
    let broken = true;
    const planner = new Planner((hear, lost) => {
      if (!broken) return line.connect(hear, lost);
      return { send: () => void setTimeout(() => lost('out of memory'), 0), close: () => {} };
    });
    const doc = new DocumentStore(makeJob(5001).doc).getDocument();
    planner.want(doc);
    expect(await planner.current()).toBeNull();
    expect(planner.state()).toMatchObject({ status: 'stopped', error: 'Could not be calculated: out of memory' });
    broken = false;
    expect((await planner.current())!.rows).toHaveLength(doc.toolpaths.length);
    planner.close();
  });
});
