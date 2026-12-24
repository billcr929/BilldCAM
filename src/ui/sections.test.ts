import { describe, expect, it } from 'vitest';
import type { Command } from '../core/commands';
import { parseDocument, serializeDocument } from '../core/file';
import type { BilldDocument } from '../core/model';
import { exportGcode } from '../cam/export';
import { planCam } from '../cam/plan';
import { MACHINES } from '../cam/post';
import { golden } from '../cam/testGolden';
import { IN, centredStock, coasterWayA, run } from '../cam/testJobs';
import { ALL_SECTIONS, SECTIONS, machineFor, sectionsUsed, startToolpath, toggleSection, withNeeds, type SectionId, type Sections } from './sections';

const OFF: Sections = new Set();
const set = (...ids: SectionId[]): Sections => new Set(ids);

/** Everything Suggest offers, taken into the job the way the CAM panel does it. */
function accepted(doc: BilldDocument, sections: Sections): BilldDocument {
  return run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => startToolpath(p.spec, sections)) });
}
const coaster = (sections: Sections, ...first: Command[]) => accepted(run(coasterWayA(), ...first), sections);
const inch: Command = { type: 'setStock', stock: centredStock(5 * IN) };

describe('everything off', () => {
  // The files round 1 (PR 7) wrote, but for the first line: round 1 had % and a
  // program number there, which other readers of Mach3 files refuse.
  it('cuts the coaster with the round 1 G-code (inches)', () => {
    const doc = coaster(OFF, inch);
    const [file, ...more] = exportGcode(doc, planCam(doc), 'coaster', 'perBit', machineFor(MACHINES[0]!, OFF)) as { text: string }[];
    expect(more).toEqual([]);
    golden('coaster-inch-round1.tap', file!.text);
  });

  it('cuts the coaster with the round 1 G-code (millimetres, zero on the bottom corner)', () => {
    const doc = coaster(OFF, { type: 'setUnits', units: 'mm' }, { type: 'setStock', stock: centredStock(5 * IN, { xyZero: { kind: 'anchor', fx: 0, fy: 0 }, zZero: 'bottom' }) });
    const files = exportGcode(doc, planCam(doc), 'coaster', 'perBit', machineFor(MACHINES[0]!, OFF)) as { text: string }[];
    golden('coaster-mm-corner-bottom-round1.tap', files[0]!.text);
  });

  it('a coaster made that way uses none of the sections', () => {
    expect([...sectionsUsed(coaster(OFF, inch))]).toEqual([]);
  });

  it('writes Mach3 G-code whatever machine was picked', () => {
    const grbl = MACHINES.find((m) => m.id === 'grbl')!;
    expect(machineFor(grbl, OFF).id).toBe(MACHINES[0]!.id);
    expect(machineFor(grbl, ALL_SECTIONS)).toBe(grbl);
  });
});

describe('switches', () => {
  it('turns on what a section needs, and turns off what needs it', () => {
    expect(toggleSection(OFF, 'inlays')).toEqual(set('inlays', 'clearing', 'vcarve', 'ramps', 'boards'));
    expect(toggleSection(set('inlays', 'clearing', 'vcarve', 'ramps', 'boards', 'text'), 'vcarve')).toEqual(set('ramps', 'boards', 'text'));
    expect(toggleSection(ALL_SECTIONS, 'text').size).toBe(SECTIONS.length - 1);
  });

  it('every switch goes on and off by itself without leaving a need open', () => {
    for (const { id } of SECTIONS) {
      const on = toggleSection(OFF, id);
      expect(withNeeds(on)).toEqual(on);
      const off = toggleSection(ALL_SECTIONS, id);
      expect(off.has(id)).toBe(false);
      expect(withNeeds(off)).toEqual(off);
    }
  });
});

describe('a job that uses a section', () => {
  it('keeps the section, so its settings can still be seen and its G-code is the same', () => {
    const doc = coaster(ALL_SECTIONS, inch);
    const sections = withNeeds(sectionsUsed(doc));
    expect([...sections]).toEqual(['ramps']);
    // Arcs are the machine's side, like the choice of machine, so they follow their own switch.
    const write = (s: Sections) => exportGcode(doc, planCam(doc), 'coaster', 'perBit', machineFor(MACHINES[0]!, s));
    expect(write(withNeeds([...sections, 'arcs']))).toEqual(write(ALL_SECTIONS));
    expect(write(sections)).toEqual(write(toggleSection(ALL_SECTIONS, 'arcs')));
  });

  it('marks rest machining', () => {
    const doc = coaster(OFF, inch);
    const id = doc.toolpaths.find((t) => t.op === 'pocket')!.id;
    expect(sectionsUsed(run(doc, { type: 'setRest', id, toolId: 'em125' }))).toEqual(set('rest'));
  });

  it('finds a side setup', () => {
    let doc = coaster(OFF, inch);
    doc = run(doc, { type: 'addBoard', stock: { ...centredStock(5 * IN), size: { kind: 'box', minX: 200, minY: 0, maxX: 300, maxY: 100 } } });
    const stock = { ...doc.stock!, size: { kind: 'side' as const, edge: 'C1', turned: false, margin: 0, x: 200, y: 0, w: 10, l: 10, h: 10, curves: [] } };
    expect(sectionsUsed({ ...doc, stock })).toEqual(set('sides', 'boards'));
  });

  it('finds what is in use on stock that is not open', () => {
    let doc = coaster(OFF, inch);
    const id = doc.toolpaths[0]!.id;
    doc = run(doc, { type: 'updateToolpath', id, patch: { leaveBottom: 0.5 } }, { type: 'addBoard', stock: { ...centredStock(5 * IN), size: { kind: 'box', minX: 200, minY: 0, maxX: 300, maxY: 100 } } });
    expect(doc.toolpaths).toHaveLength(0);
    expect(sectionsUsed(doc)).toEqual(set('leave', 'boards'));
    expect(sectionsUsed(parseDocument(serializeDocument(doc)))).toEqual(set('leave', 'boards'));
  });
});
