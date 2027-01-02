import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from './commands';
import { createDocument, type BilldDocument } from './model';
import { findLoops } from './regions';

function run(doc: BilldDocument, ...cmds: Command[]): BilldDocument {
  for (const c of cmds) {
    const r = applyCommand(doc, c);
    if (!r.ok) throw new Error(r.error);
    doc = r.doc;
  }
  return doc;
}
const at = (x: number, y: number) => ({ x, y });

/** A 10 mm triangle, with a gap at its last corner when `gap` is set, repeated three times. */
function row(gap = 0): BilldDocument {
  const doc = run(createDocument('mm'), {
    type: 'addCurves',
    points: [at(0, 0), at(10, 0), at(5, 8), at(0, gap)],
    curves: [
      { kind: 'line', a: 0, b: 1 },
      { kind: 'line', a: 1, b: 2 },
      { kind: 'line', a: 2, b: gap ? 3 : 0 },
    ],
  } as Command);
  return run(doc, { type: 'addPattern', ids: Object.keys(doc.sketch.curves), layout: { kind: 'grid', cols: 3, rows: 1, dx: 20, dy: 20, angle: 0 } });
}

describe('node edits on a pattern', () => {
  it('a node added to the original shows in every copy, and what cuts them keeps its shapes', () => {
    let doc = row();
    const id = doc.patterns[0]!.sources[0]!;
    const key = findLoops(doc, true).find((l) => l.curveIds.includes(id))!.key;
    const copy = findLoops(doc, true).find((l) => l.key.includes(`${id}~`))!.key;
    doc = run(doc, { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 5 } } as unknown as Command);
    doc = run(doc, { type: 'insertNodes', at: [{ curveId: id, t: 0.5 }] });
    expect(doc.patterns[0]!.sources).toHaveLength(4);
    const loops = findLoops(doc, true);
    expect(loops).toHaveLength(3);
    expect(loops.every((l) => l.curveIds.length === 4)).toBe(true);
    expect(loops.map((l) => l.key)).toContain(doc.steps[0]!.profiles[0]!.key);
    expect(copy.split(',')).toHaveLength(3);
  });
  it('refuses to edit a copy by itself', () => {
    const doc = row();
    const copy = Object.keys(doc.sketch.curves).find((id) => id.includes('~'))!;
    const r = applyCommand(doc, { type: 'insertNodes', at: [{ curveId: copy, t: 0.5 }] });
    expect(r.ok ? '' : r.error).toBe('Part of Pattern1; edit the original');
  });
  it.each(['join', 'line'] as const)('closing gaps (%s) closes every copy', (how) => {
    let doc = row(1);
    expect(findLoops(doc, true)).toHaveLength(0);
    doc = run(doc, { type: 'closeGaps', ids: Object.keys(doc.sketch.curves), gap: 2, how });
    expect(findLoops(doc, true)).toHaveLength(3);
    // And they stay closed, still a pattern.
    doc = run(doc, { type: 'updatePattern', id: doc.patterns[0]!.id, layout: { kind: 'grid', cols: 5, rows: 1, dx: 20, dy: 20, angle: 0 } });
    expect(findLoops(doc, true)).toHaveLength(5);
  });
});
