import { describe, expect, it } from 'vitest';
import { applyCommand } from './commands';
import { BilldFileError, parseDocument, serializeDocument } from './file';
import { createDocument, type BilldDocument } from './model';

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
