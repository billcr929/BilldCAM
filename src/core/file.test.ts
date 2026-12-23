import { describe, expect, it } from 'vitest';
import { applyCommand } from './commands';
import { BilldFileError, parseDocument, serializeDocument } from './file';
import { createDocument, type BilldDocument } from './model';
import { centredStock, coasterWayA, rectCommand, run } from '../cam/testJobs';
import { exportGcode } from '../cam/export';
import { planCam } from '../cam/plan';

describe('.billd file', () => {
  it('round-trips a document exactly', () => {
    let doc: BilldDocument = createDocument();
    for (const cmd of [
      { type: 'addLayer', name: 'Text' },
      { type: 'setLayerVisible', id: 'L1', visible: false },
      { type: 'setUnits', units: 'mm' },
    ] as const) {
      doc = applyCommand(doc, cmd).doc;
    }
    expect(parseDocument(serializeDocument(doc))).toEqual(doc);
  });

  it('round-trips the feature list, and opens files from before it existed', () => {
    let doc: BilldDocument = createDocument();
    for (const cmd of [
      { type: 'addCurves', points: [{ x: 0, y: 0 }], curves: [{ kind: 'circle', center: 0, r: 10 }] },
      { type: 'addStep', kind: 'extrude', profiles: [{ kind: 'shape', key: 'C3' }], start: { kind: 'sketch' }, go: { kind: 'distance', d: 5 } },
      {
        type: 'addStep',
        kind: 'cut',
        profiles: [{ kind: 'area', key: 'C3', holes: [] }],
        start: { kind: 'value', stepId: 'S4', value: 'top' },
        go: { kind: 'upTo', level: { kind: 'height', z: 2 } },
      },
      { type: 'renameStep', id: 'S5', name: 'Recess' },
      { type: 'setStepEnabled', id: 'S5', enabled: false },
    ] as const) {
      const r = applyCommand(doc, cmd);
      if (!r.ok) throw new Error(r.error);
      doc = r.doc;
    }
    expect(doc.steps).toHaveLength(2);
    expect(parseDocument(serializeDocument(doc))).toEqual(doc);
    expect(parseDocument('{"format":"billdcam","version":1,"units":"in","layers":[{"id":"L1","name":"a"}]}').steps).toEqual([]);
    expect(() => parseDocument('{"format":"billdcam","version":1,"units":"in","layers":[{"id":"L1","name":"a"}],"steps":[{"id":"S1"}]}')).toThrow(
      /Feature 1 is damaged/,
    );
  });

  it('is readable JSON with a format tag', () => {
    const text = serializeDocument(createDocument());
    expect(JSON.parse(text)).toMatchObject({ format: 'billdcam', version: 1, units: 'in' });
  });

  it('gives plain errors for bad files', () => {
    expect(() => parseDocument('not json')).toThrow(BilldFileError);
    expect(() => parseDocument('{"format":"other"}')).toThrow(/Not a BilldCAM file/);
    expect(() => parseDocument('{"format":"billdcam","version":9}')).toThrow(/version 9/);
    expect(() => parseDocument('{"format":"billdcam","version":1,"units":"in","layers":[]}')).toThrow(/no layers/);
    expect(() =>
      parseDocument('{"format":"billdcam","version":1,"units":"in","layers":[{"id":"L1","name":"a"},{"id":"L1","name":"b"}]}'),
    ).toThrow(/used twice/);
  });

  it('repairs small problems instead of refusing the file', () => {
    const doc = parseDocument(
      '{"format":"billdcam","version":1,"units":"mm","layers":[{"id":"L7","name":"A","color":"pink"}],"activeLayerId":"gone","nextId":1}',
    );
    expect(doc.activeLayerId).toBe('L7');
    expect(doc.nextId).toBe(8);
    expect(doc.layers[0]).toMatchObject({ visible: true, locked: false, color: '#1E2124' });
  });
});

/** The coaster with both toolpaths accepted and X/Y zero picked on a corner of a separate square. */
function jobWithPickedZero(): { doc: BilldDocument; square: string[]; pointId: string } {
  const before = coasterWayA();
  let doc = run(before, rectCommand(-60, -60, -55, -55));
  const square = Object.keys(doc.sketch.curves).filter((id) => !before.sketch.curves[id]);
  const pointId = Object.values(doc.sketch.points).find((p) => p.x === -60 && p.y === -60)!.id;
  doc = run(doc, { type: 'setStock', stock: centredStock(130, { xyZero: { kind: 'point', pointId } }) });
  doc = run(doc, { type: 'acceptToolpaths', toolpaths: planCam(doc).proposals.map((p) => p.spec) });
  return { doc, square, pointId };
}
const gcode = (doc: BilldDocument) => {
  const out = exportGcode(doc, planCam(doc), 'job', 'perBit');
  if (typeof out === 'string') throw new Error(out);
  return out;
};

describe('jobs that used to save but not open', () => {
  it('removing the stock keeps the toolpaths, through a save, until there is stock again', () => {
    const { doc } = jobWithPickedZero();
    const bare = run(doc, { type: 'clearStock' });
    const opened = parseDocument(serializeDocument(bare));
    expect(opened).toEqual(bare);
    expect(opened.toolpaths).toHaveLength(2);
    expect(gcode(run(opened, { type: 'setStock', stock: doc.stock! }))).toEqual(gcode(doc));
  });

  it('gives a kept toolpath a bit from the new stock when its own is not there', () => {
    const { doc } = jobWithPickedZero();
    const material = doc.stock!.material;
    const other = { ...material, tools: material.tools.map((t) => ({ ...t, id: `x-${t.id}` })), cuts: [], pocketTool: `x-${material.pocketTool}`, profileTool: `x-${material.profileTool}` };
    const opened = parseDocument(serializeDocument(run(doc, { type: 'clearStock' })));
    const next = run(opened, { type: 'setStock', stock: { ...doc.stock!, material: other } });
    expect(next.toolpaths.every((t) => t.toolId.startsWith('x-'))).toBe(true);
    expect(parseDocument(serializeDocument(next))).toEqual(next);
  });

  it('deleting the shape under X/Y zero leaves zero where it was', () => {
    const { doc, square } = jobWithPickedZero();
    const after = run(doc, { type: 'deleteCurves', ids: square });
    expect(after.stock!.xyZero).toEqual({ kind: 'xy', x: -60, y: -60 });
    expect(parseDocument(serializeDocument(after))).toEqual(after);
    expect(gcode(after)).toEqual(gcode(doc));
  });

  it('deleting the layer under X/Y zero does too', () => {
    let doc = run(coasterWayA(), { type: 'addLayer', name: 'Marks' });
    const layer = doc.activeLayerId;
    doc = run(doc, rectCommand(-60, -60, -55, -55));
    const pointId = Object.values(doc.sketch.points).find((p) => p.x === -60 && p.y === -60)!.id;
    doc = run(doc, { type: 'setStock', stock: centredStock(130, { xyZero: { kind: 'point', pointId } }) }, { type: 'removeLayer', id: layer });
    expect(doc.stock!.xyZero).toEqual({ kind: 'xy', x: -60, y: -60 });
    expect(parseDocument(serializeDocument(doc))).toEqual(doc);
  });

  it('opens a file already saved without its zero point, and makes no G-code until zero is picked', () => {
    const { doc, square, pointId } = jobWithPickedZero();
    // What older versions saved: the point gone, the stock still naming it. Even with a bad nextId.
    const raw = JSON.parse(serializeDocument(run(doc, { type: 'deleteCurves', ids: square })));
    raw.stock.xyZero = { kind: 'point', pointId };
    raw.nextId = 0;
    const opened = parseDocument(JSON.stringify(raw));
    expect(opened.toolpaths).toHaveLength(2);
    expect(planCam(opened).stock).toMatch(/zero point is gone/);
    expect(typeof exportGcode(opened, planCam(opened), 'job', 'perBit')).toBe('string');
    expect(parseDocument(serializeDocument(opened))).toEqual(opened);
    // New points don't take the missing point's id and silently become zero.
    const drawn = run(opened, rectCommand(0, 100, 5, 105), rectCommand(20, 100, 25, 105));
    expect(drawn.sketch.points[pointId]).toBeUndefined();
    const fixed = run(opened, { type: 'setStock', stock: { ...opened.stock!, xyZero: { kind: 'xy', x: -60, y: -60 } } });
    expect(gcode(fixed)).toEqual(gcode(doc));
  });

  it('names what it can’t open instead of calling it damaged', () => {
    const raw = JSON.parse(serializeDocument(jobWithPickedZero().doc));
    raw.toolpaths[0].op = 'engrave';
    expect(() => parseDocument(JSON.stringify(raw))).toThrow(/Pocket1.*engrave/);
  });
});

describe('a job with several stock setups', () => {
  it('keeps X/Y zero on stock that isn’t open when its point is deleted', () => {
    const { doc } = jobWithPickedZero();
    const size = { kind: 'box', minX: 500, minY: 0, maxX: 600, maxY: 100 } as const;
    const two = run(doc, { type: 'addBoard', stock: { ...doc.stock!, size, xyZero: { kind: 'anchor', fx: 0, fy: 0 } } });
    const zero = () => two.boards![0]!.setup!.stock.xyZero as { pointId: string };
    const at = two.sketch.points[zero().pointId]!;
    const ids = Object.values(two.sketch.curves).filter((c) => 'a' in c && [c.a, c.b].includes(at.id)).map((c) => c.id);
    const after = run(two, { type: 'deleteCurves', ids });
    expect(after.sketch.points[at.id]).toBeUndefined();
    expect(after.boards![0]!.setup!.stock.xyZero).toEqual({ kind: 'xy', x: at.x, y: at.y });
    expect(parseDocument(serializeDocument(after))).toEqual(after);
  });

  it('opens when a setup that isn’t open lost its zero point, and new points never take its place', () => {
    const { doc } = jobWithPickedZero();
    const size = { kind: 'box', minX: 500, minY: 0, maxX: 600, maxY: 100 } as const;
    const raw = JSON.parse(serializeDocument(run(doc, { type: 'addBoard', stock: { ...doc.stock!, size, xyZero: { kind: 'anchor', fx: 0, fy: 0 } } })));
    raw.boards[0].setup.stock.xyZero.pointId = 'P9000';
    raw.nextId = 0;
    expect(parseDocument(JSON.stringify(raw)).nextId).toBeGreaterThan(9000);
  });
});
