// The playing simulator with bits, faces and machines it didn't know when it was made.
import { describe, expect, it } from 'vitest';
import type { Command } from '../core/commands';
import { createDocument, type BilldDocument, type Stock } from '../core/model';
import { shapeAt } from '../nest/testJobs';
import { planCam } from './plan';
import { MACHINES } from './post';
import { playJob, simulateJob } from './simulateJob';
import { HARD_MAPLE, IN, centredStock, rectCommand, run } from './testJobs';

const stock = (over: Partial<Stock> = {}): Command => ({
  type: 'setStock',
  stock: centredStock(1, { size: { kind: 'box', minX: 0, minY: 0, maxX: 6 * IN, maxY: 4 * IN }, thickness: { kind: 'custom', t: 0.75 * IN }, xyZero: { kind: 'anchor', fx: 0, fy: 0 }, ...over }),
});
const cut = (doc: BilldDocument, op: 'pocket' | 'vcarve', x: number, over = {}): Command => ({
  type: 'addToolpath',
  toolpath: { name: op, op, toolId: HARD_MAPLE.tools.find((t) => (op === 'vcarve' ? t.type === 'vbit' : t.id === HARD_MAPLE.pocketTool))!.id, direction: 'climb', tabs: 0, enabled: true, shapes: [shapeAt(doc, x * IN, 2 * IN)], startDepth: 0, cutDepth: 0.25 * IN, ...over },
});
const shapes = (over: Partial<Stock> = {}) => run(createDocument('in'), rectCommand(1 * IN, 1 * IN, 2.5 * IN, 3 * IN), rectCommand(3.5 * IN, 1 * IN, 5 * IN, 3 * IN), stock(over));
const played = (doc: BilldDocument, machine = MACHINES[0]!) => {
  const plan = planCam(doc);
  expect(plan.rows.map((r) => r.error)).toEqual(plan.rows.map(() => null));
  const res = playJob(doc, plan, 'x', 0.4, machine);
  const whole = simulateJob(doc, plan, 'x', 0.4, machine);
  if (typeof res === 'string' || typeof whole === 'string') throw new Error(String(res));
  expect(res.grid).toEqual(whole.grid);
  expect(res.hits).toEqual(whole.hits);
  return res;
};

describe('playing a job', () => {
  it('plays a pocket and a V-carve, and ends as the finished cut', () => {
    let doc = shapes();
    doc = run(doc, cut(doc, 'pocket', 2), cut(doc, 'vcarve', 4));
    const res = played(doc);
    const [{ play }] = res.faces as [(typeof res.faces)[0]];
    expect(res.faces).toHaveLength(1);
    expect(play.parts.map((p) => p.name)).toEqual(['pocket', 'vcarve']);
    expect(play.hits).toEqual([]);
    play.seek(play.duration);
    expect(play.grid.h).toEqual(res.grid.h);
    play.seek(play.parts[1]!.start);
    const mid = play.grid.h.slice();
    play.seek(play.duration / 5);
    play.seek(play.parts[1]!.start);
    expect(play.grid.h).toEqual(mid);
  });

  it.each(['top', 'bottom'] as const)('plays each face of a two-sided job in its order, %s first', (first) => {
    let doc = shapes({ twoSided: { turn: 'leftRight', first } });
    doc = run(doc, cut(doc, 'pocket', 2), cut(doc, 'pocket', 4, { side: 'bottom' }));
    const res = played(doc);
    expect(res.faces.map((f) => f.side)).toEqual(first === 'top' ? ['top', 'bottom'] : ['bottom', 'top']);
    expect(res.faces.flatMap((f) => f.play.hits)).toEqual([]);
    expect(res.grid.under).toBeDefined();
  });

  it('plays every machine’s G-code alike, with each toolpath starting at its own time', () => {
    let doc = shapes();
    doc = run(doc, cut(doc, 'pocket', 2), cut(doc, 'pocket', 4));
    const [first, ...rest] = MACHINES.map((m) => played(doc, m).faces[0]!.play);
    expect(first!.parts).toHaveLength(2);
    expect(first!.parts[1]!.start).toBeGreaterThan(first!.duration / 4);
    for (const p of rest) {
      expect(p.duration).toBeCloseTo(first!.duration, 0);
      expect(p.parts[1]!.start).toBeCloseTo(first!.parts[1]!.start, 0);
    }
  });
});
