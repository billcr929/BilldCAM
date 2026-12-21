import { describe, expect, it } from 'vitest';
import { applyCommand } from './commands';
import { parseDocument, serializeDocument } from './file';
import { planCam } from '../cam/plan';
import { IN, centredStock, coasterWayA, run } from '../cam/testJobs';

describe('stock and toolpath commands', () => {
  const withStock = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN) });

  it('checks the stock setup', () => {
    const bad = (over: Parameters<typeof centredStock>[1]) => {
      const r = applyCommand(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN, over) });
      return r.ok ? null : r.error;
    };
    expect(bad({ size: { kind: 'box', minX: 0, minY: 0, maxX: 0, maxY: 10 } })).toBe('Stock width and length must be more than zero');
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
    expect(again.ok ? null : again.error).toBe('Extrude 1 outline already has a toolpath');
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
