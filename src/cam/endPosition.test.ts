import { describe, expect, it } from 'vitest';
import { applyCommand } from '../core/commands';
import { parseDocument, serializeDocument } from '../core/file';
import type { EndAt } from '../core/model';
import { exportGcode } from './export';
import { planCam } from './plan';
import { IN, centredStock, coasterWayA, run } from './testJobs';

const tail = (endAt?: EndAt, zZero: 'top' | 'bottom' = 'top') => {
  let doc = run(coasterWayA(), { type: 'setStock', stock: centredStock(5 * IN, { zZero, ...(endAt ? { endAt } : {}) }) });
  doc = run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
  const files = exportGcode(doc, planCam(doc), 'coaster', 'perBit');
  if (typeof files === 'string') throw new Error(files);
  return files[0]!.text.trimEnd().split('\n').map((l) => l.replace(/^N\d+ /, '')).slice(-4);
};

describe('end position', () => {
  it('stays above the last cut unless asked', () => {
    expect(tail().slice(1)).toEqual(['G0 Z0.2000', 'M5', 'M30']);
  });

  it('lifts, stops the spindle, then goes to the spot', () => {
    expect(tail({ x: -3 * IN, y: 30 * IN, z: 2 * IN })).toEqual(['G0 Z2.0000', 'M5', 'G0 X-3.0000 Y30.0000', 'M30']);
    // The height is above the stock (1/2" thick here), wherever Z zero is.
    expect(tail({ x: 0, y: 0, z: 2 * IN }, 'bottom')).toEqual(['G0 Z2.5000', 'M5', 'G0 X0.0000 Y0.0000', 'M30']);
  });

  it('never travels lower than safe Z', () => {
    expect(tail({ x: 0, y: 0, z: 0.05 * IN })[0]).toBe('G0 Z0.2000');
  });

  it('is saved with the job, follows equations, and refuses numbers that make no sense', () => {
    const stock = centredStock(5 * IN, { endAt: { x: 0, y: 0, z: IN }, exprs: { endY: 'reach + 2' } });
    const doc = run(coasterWayA(), { type: 'addVariable', name: 'reach', text: '28' }, { type: 'setStock', stock });
    expect(doc.stock!.endAt).toEqual({ x: 0, y: expect.closeTo(30 * IN), z: IN });
    expect(parseDocument(serializeDocument(doc)).stock).toEqual(doc.stock);
    for (const bad of [{ x: NaN }, { y: 1e9 }, { z: 0 }, { z: 1e6 }]) {
      expect(applyCommand(doc, { type: 'setStock', stock: { ...stock, endAt: { x: 0, y: 0, z: IN, ...bad } } }).ok).toBe(false);
    }
  });
});
