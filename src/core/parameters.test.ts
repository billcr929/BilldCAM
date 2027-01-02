import { describe, expect, it } from 'vitest';
import { HARD_MAPLE, IN, centredStock, coasterWayA, run } from '../cam/testJobs';
import { readBox } from './expr';
import { listParameters } from './parameters';
import { variableLookup } from './variables';
import type { BilldDocument } from './model';

/** A job with something in every kind of box. */
function job(): BilldDocument {
  let doc = run(coasterWayA(), { type: 'addVariable', name: 'thick', text: '0.5' }, { type: 'addVariable', name: 'n', text: '4', kind: 'number' });
  const outline = Object.keys(doc.sketch.curves)[0]!;
  doc = run(
    doc,
    { type: 'addPattern', ids: [outline], layout: { kind: 'grid', cols: 2, dx: 5 * IN, rows: 1, dy: IN, angle: 0 }, exprs: { cols: 'n / 2' } },
    { type: 'addStep', kind: 'carve', profiles: [{ kind: 'shape', key: outline }], start: { kind: 'height', z: IN }, go: { kind: 'upTo', level: { kind: 'height', z: 5 } }, wallAngle: 30 },
    { type: 'setStock', stock: centredStock(12 * IN, { thickness: { kind: 'custom', t: IN } }) },
    {
      type: 'addToolpath',
      toolpath: {
        name: 'Rim', op: 'profileOutside', toolId: HARD_MAPLE.profileTool, direction: 'climb', tabs: 4, enabled: true, shapes: [outline],
        rpm: 9000, feed: 1000, plunge: 500, stepdown: 2, stepover: 0.4, startDepth: 1, cutDepth: 3,
        bottomFinish: { passes: 1, leave: 0.2, stepover: 0.2 }, sideFinish: { passes: 2, step: 0.3, depth: 2, reverse: false },
      },
    },
  );
  return run(doc, { type: 'addPattern', ids: [outline], layout: { kind: 'circle', count: 3, x: 300, y: 0, sweep: 360, turn: true } });
}

describe('the parameter list', () => {
  it('has every box, by owner', () => {
    const owners = new Map<string, string[]>();
    for (const p of listParameters(job())) owners.set(p.owner, [...(owners.get(p.owner) ?? []), p.label]);
    expect(Object.fromEntries(owners)).toEqual({
      Pattern1: ['Columns', 'Column spacing', 'Rows', 'Row spacing', 'Angle'],
      Pattern2: ['Count', 'Center X', 'Center Y', 'Angle'],
      Extrude1: ['Distance'],
      Pocket1: ['Distance'],
      Carve1: ['Start height', 'To height', 'Wall angle'],
      Stock: ['Width (X)', 'Depth (Y)', 'Left X', 'Front Y', 'Thickness', 'Safe Z'],
      Rim: [
        'Start depth', 'Cut depth', 'Spindle', 'Feed', 'Plunge', 'Pass depth', 'Stepover', 'Tabs',
        'Bottom finish passes', 'Bottom finish depth', 'Bottom finish stepover', 'Side finish passes', 'Side finish depth', 'Side finish stepover',
      ],
    });
  });

  it('each one can be set to a number and to an equation, and nothing else changes', () => {
    const doc = job();
    const before = listParameters(doc);
    for (const p of before) {
      // A value a little different from now, that the box can take.
      const whole = /Columns|Rows|Count|passes|Tabs/.test(p.label);
      const typed = whole ? p.value + 1 : p.value === 0 ? 1 : p.label === 'Angle' ? 90 : p.value * 0.9;
      const plain = run(doc, p.set(typed));
      const after = listParameters(plain);
      expect(after.find((x) => x.id === p.id), p.id).toMatchObject({ value: expect.closeTo(typed, 6) });
      expect(after.find((x) => x.id === p.id)!.expr).toBeUndefined();
      for (const x of after) if (x.id !== p.id) expect(x.value, `${x.id} after ${p.id}`).toBeCloseTo(before.find((y) => y.id === x.id)!.value, 6);

      const text = p.kind === 'number' ? `n * ${typed} / n` : p.kind === 'rate' ? `n * ${typed / IN} / n` : `thick * ${typed} / thick * 1mm`;
      const read = readBox(text, p.kind, doc.units, variableLookup(doc.variables));
      if (typeof read === 'string') throw new Error(`${p.id}: ${read}`);
      const linked = run(doc, p.set(read.value, read.expr));
      expect(listParameters(linked, (toolpath) => ({ toolpath })).find((x) => x.id === p.id)!.expr, p.id).toBe(text);
    }
  });
});
