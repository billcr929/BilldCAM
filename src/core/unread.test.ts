import { describe, expect, it } from 'vitest';
import { centredStock, coasterWayA, run } from '../cam/testJobs';
import { planCam } from '../cam/plan';
import { parseDocument, serializeDocument } from './file';
import { copyPath, unreadSettings } from './unread';

function job() {
  const doc = run(coasterWayA(), { type: 'setStock', stock: centredStock(130) });
  return run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
}
const check = (raw: unknown) => {
  const text = JSON.stringify(raw);
  return unreadSettings(text, parseDocument(text));
};
const file = () => JSON.parse(serializeDocument(job()));

describe('settings a file has that this version does not', () => {
  it('says nothing about its own files, or files from before a feature', () => {
    expect(check(file())).toEqual([]);
    expect(check({ format: 'billdcam', version: 1, units: 'in', layers: [{ id: 'L1', name: 'a' }] })).toEqual([]);
    const { stock: _s, ...bare } = file();
    expect(check(bare)).toEqual([]);
  });

  it('says nothing about small repairs and empty lists', () => {
    const raw = file();
    raw.nextId = 1;
    raw.activeLayerId = 'gone';
    raw.sketch.points.P999 = { id: 'P999', x: 1, y: 1 };
    raw.patterns = [];
    raw.constraints = {};
    expect(check(raw)).toEqual([]);
  });

  it('lists each lost setting by the thing it is on', () => {
    const raw = file();
    raw.toolpaths[0].leaveSides = 0.5;
    raw.toolpaths[0].leaveBottom = -0.2;
    raw.toolpaths[1].side = 'bottom';
    raw.patterns = [{ id: 'A9' }];
    raw.fillets = [{ id: 'F10' }];
    raw.stock.twoSided = { turn: 'leftRight', first: 'top' };
    raw.stock.material.tools[0].notes = 'dull';
    raw.sketch.guides = { G1: {} };
    expect(check(raw)).toEqual([
      'Sketch: guides',
      `${raw.stock.material.tools[0].name}: notes`,
      'Stock setup: two sided',
      'Pocket1: leave sides, leave bottom',
      `${raw.toolpaths[1].name}: cut from the other side`,
      'Job: patterns, fillets',
    ]);
  });

  it('lists a choice this version would replace with its own', () => {
    const raw = file();
    raw.toolpaths[0].direction = 'mixed';
    expect(check(raw)).toEqual(['Pocket1: direction']);
  });

  it('suggests a different name for the copy', () => {
    expect(copyPath('C:\\jobs\\Coaster.billd')).toBe('C:\\jobs\\Coaster (copy).billd');
    expect(copyPath('Coaster (copy).billd')).toBe('Coaster (copy) 2.billd');
  });
});
