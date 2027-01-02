import { describe, expect, it } from 'vitest';
import { applyCommand } from './commands';
import { parseDocument, serializeDocument } from './file';
import { planCam } from '../cam/plan';
import { IN, centredStock, coasterWayA, run } from '../cam/testJobs';
import { onlyThese } from '../cam/background/host';

describe('stock and toolpath commands', () => {
  const withStock = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) });

  it('checks the stock setup', () => {
    const bad = (over: Parameters<typeof centredStock>[1]) => {
      const r = applyCommand(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN, over) });
      return r.ok ? null : r.error;
    };
    expect(bad({ size: { kind: 'box', minX: 0, minY: 0, maxX: 0, maxY: 10 } })).toBe('Stock width and depth must be more than zero');
    expect(bad({ thickness: { kind: 'custom', t: 0 } })).toBe('Thickness must be more than zero');
    expect(bad({ xyZero: { kind: 'point', pointId: 'P999' } })).toBe('X/Y zero point is not in the sketch');
    expect(bad({ safeZ: -1 })).toBe('Safe Z must be more than zero');
    expect(bad({})).toBeNull();
  });

  it('accepts proposals in cutting order, once each', () => {
    const plan = planCam(withStock);
    const specs = plan.proposals.map((p) => p.spec).reverse();
    const doc = run(withStock, { type: 'acceptToolpaths', toolpaths: specs });
    expect(doc.toolpaths.map((t) => [t.id, t.op])).toEqual([
      [`T${withStock.nextId + 1}`, 'pocket'],
      [`T${withStock.nextId}`, 'profileOutside'],
    ]);
    const again = applyCommand(doc, { type: 'acceptToolpaths', toolpaths: [specs[0]!] });
    expect(again.ok ? null : again.error).toBe('Extrude1 outline already has a toolpath');
  });

  it('changes settings, and unsetting one follows the material again', () => {
    const doc = run(withStock, { type: 'acceptToolpaths', toolpaths: planCam(withStock).proposals.map((p) => p.spec) });
    const id = doc.toolpaths[0]!.id;
    const fast = run(doc, { type: 'updateToolpath', id, patch: { feed: 2000, tabs: 0 } });
    expect(fast.toolpaths[0]!.feed).toBe(2000);
    const back = run(fast, { type: 'updateToolpath', id, patch: { feed: undefined } });
    expect('feed' in back.toolpaths[0]!).toBe(false);
    const r = applyCommand(doc, { type: 'updateToolpath', id, patch: { stepover: 1.5 } });
    expect(r.ok ? null : r.error).toBe('Stepover must be 5% to 90%');
  });

  it('saves and opens stock and toolpaths', () => {
    const doc = run(withStock, { type: 'acceptToolpaths', toolpaths: planCam(withStock).proposals.map((p) => p.spec) });
    const back = parseDocument(serializeDocument(doc));
    expect(back).toEqual(doc);
  });

  it('opens files from before stage 5', () => {
    const old = JSON.parse(serializeDocument(coasterWayA()));
    delete old.stock;
    delete old.toolpaths;
    const back = parseDocument(JSON.stringify(old));
    expect(back.stock).toBeNull();
    expect(back.toolpaths).toEqual([]);
  });
});

describe('save to bit', () => {
  it('moves a toolpath’s own numbers onto the bit for this material', () => {
    let doc = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) });
    doc = run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
    const tp = doc.toolpaths[0]!;
    doc = run(doc, { type: 'updateToolpath', id: tp.id, patch: { feed: 1000, rpm: 12000 } });
    const r = applyCommand(doc, { type: 'saveToBit', id: tp.id });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const cut = r.doc.stock!.material.cuts.find((c) => c.toolId === tp.toolId)!;
    expect([cut.feed, cut.rpm, cut.plunge]).toEqual([1000, 12000, 20 * IN]);
    expect(r.doc.toolpaths[0]!.feed).toBeUndefined();
    expect(planCam(r.doc).rows[0]!.cut!.feed).toBe(1000);
    const again = applyCommand(r.doc, { type: 'saveToBit', id: tp.id });
    expect(again.ok ? null : again.error).toBe('Nothing to save');
  });

  it('keeps hand-made toolpaths, their shapes, depths and finishing through save and open', () => {
    let doc = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) });
    doc = run(doc, {
      type: 'addToolpath',
      toolpath: {
        name: 'Mine', op: 'pocket', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, shapes: ['a', 'b'],
        startDepth: 0, cutDepth: 3, bottomFinish: { passes: 1, leave: 0.2, stepover: 0.2 }, sideFinish: { passes: 2, step: 0.1, reverse: true }, rampAngle: 3, plungeStraight: true,
      },
    });
    expect(parseDocument(serializeDocument(doc)).toolpaths).toEqual(doc.toolpaths);
    const bad = applyCommand(doc, { type: 'updateToolpath', id: doc.toolpaths[0]!.id, patch: { sideFinish: { passes: 0, reverse: false } } });
    expect(bad.ok ? null : bad.error).toBe('Finish passes must be 1 to 10');
  });
});

describe('cutting order', () => {
  it('moves a toolpath, and new ones keep the order the user set', () => {
    let doc = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) });
    doc = run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
    const [pocket, outline] = doc.toolpaths.map((t) => t.id) as [string, string];
    doc = run(doc, { type: 'moveToolpath', id: outline, to: 0 });
    expect(doc.toolpaths.map((t) => t.id)).toEqual([outline, pocket]);
    // Changing an operation doesn't reorder.
    doc = run(doc, { type: 'updateToolpath', id: pocket, patch: { op: 'profileInside' } });
    expect(doc.toolpaths.map((t) => t.id)).toEqual([outline, pocket]);
    // A new pocket goes after the last pocket-or-earlier one, here at the top.
    doc = run(doc, { type: 'addToolpath', toolpath: { name: 'P', op: 'pocket', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, shapes: [] } });
    expect(doc.toolpaths.map((t) => t.name)).toEqual(['P', 'Extrude1 outline', 'Pocket1']);
    const bad = applyCommand(doc, { type: 'moveToolpath', id: 'T999', to: 0 });
    expect(bad.ok ? null : bad.error).toBe('That toolpath is gone');
  });
});

describe('Cancel in toolpath settings', () => {
  const start = () => {
    const doc = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) });
    return run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
  };

  it('puts a toolpath back as it was, where it is in the order now', () => {
    const doc = start();
    const [pocket, outline] = doc.toolpaths as [typeof doc.toolpaths[0], typeof doc.toolpaths[0]];
    let now = run(doc, { type: 'updateToolpath', id: pocket!.id, patch: { feed: 2000, name: 'Changed' } });
    now = run(now, { type: 'moveToolpath', id: pocket!.id, to: 1 });
    now = run(now, { type: 'restoreToolpath', id: pocket!.id, toolpaths: [pocket!] });
    expect(now.toolpaths).toEqual([outline, pocket]);
  });

  it('takes a new toolpath away, and refuses others', () => {
    const doc = start();
    const added = run(doc, { type: 'addToolpath', toolpath: { name: 'P', op: 'pocket', toolId: 'em250', direction: 'climb', tabs: 0, enabled: true, shapes: [] } });
    const id = added.toolpaths.find((t) => t.name === 'P')!.id;
    expect(run(added, { type: 'restoreToolpath', id, toolpaths: [] }).toolpaths).toEqual(doc.toolpaths);
    const bad = applyCommand(added, { type: 'restoreToolpath', id, toolpaths: [doc.toolpaths[0]!] });
    expect(bad.ok ? null : bad.error).toBe('Only that toolpath and those that follow it can be put back');
  });

  it('saves the selected toolpaths only by unticking the rest', () => {
    const doc = start();
    const [a, b] = doc.toolpaths;
    expect(onlyThese(doc, [b!.id]).toolpaths.map((t) => t.enabled)).toEqual([false, true]);
    expect(onlyThese(doc, [a!.id, b!.id]).toolpaths).toEqual(doc.toolpaths);
  });
});
