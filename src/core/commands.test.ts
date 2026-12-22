import { describe, expect, it } from 'vitest';
import { applyCommand, type Command } from './commands';
import { createDocument, type BilldDocument } from './model';
import { deepFreeze } from './store';

function run(doc: BilldDocument, ...cmds: Command[]): BilldDocument {
  for (const cmd of cmds) {
    const r = applyCommand(doc, cmd);
    if (!r.ok) throw new Error(r.error);
    doc = r.doc;
  }
  return doc;
}

describe('new document', () => {
  it('starts blank: one layer, inches, no stock', () => {
    const doc = createDocument();
    expect(doc.units).toBe('in');
    expect(doc.layers).toHaveLength(1);
    expect(doc.layers[0]?.name).toBe('Layer 1');
    expect(doc.activeLayerId).toBe('L1');
    expect(doc.stock).toBeNull();
    expect(doc.toolpaths).toEqual([]);
  });
});

describe('applyCommand', () => {
  it('never mutates the document it is given', () => {
    const doc = deepFreeze(createDocument());
    const cmds: Command[] = [
      { type: 'setUnits', units: 'mm' },
      { type: 'addLayer' },
      { type: 'renameLayer', id: 'L1', name: 'Outline' },
      { type: 'setLayerColor', id: 'L1', color: '#112233' },
      { type: 'setLayerVisible', id: 'L1', visible: false },
      { type: 'setLayerLocked', id: 'L1', locked: true },
    ];
    for (const cmd of cmds) expect(() => applyCommand(doc, cmd)).not.toThrow();
  });

  it('is repeatable: same input gives the same output', () => {
    const a = run(createDocument(), { type: 'addLayer' }, { type: 'addLayer', name: 'Text' });
    const b = run(createDocument(), { type: 'addLayer' }, { type: 'addLayer', name: 'Text' });
    expect(a).toEqual(b);
  });

  it('switches units', () => {
    expect(run(createDocument(), { type: 'setUnits', units: 'mm' }).units).toBe('mm');
  });

  it('adds a layer on top and makes it active', () => {
    const doc = run(createDocument(), { type: 'addLayer' });
    expect(doc.layers.map((l) => l.name)).toEqual(['Layer 2', 'Layer 1']);
    expect(doc.activeLayerId).toBe('L2');
    expect(doc.nextId).toBe(3);
  });

  it('gives new layers names that are not taken', () => {
    const doc = run(createDocument(), { type: 'renameLayer', id: 'L1', name: 'Layer 2' }, { type: 'addLayer' });
    expect(doc.layers[0]?.name).toBe('Layer 3');
  });

  it('renames, trimming spaces, and refuses an empty name', () => {
    const doc = run(createDocument(), { type: 'renameLayer', id: 'L1', name: '  Outline ' });
    expect(doc.layers[0]?.name).toBe('Outline');
    const r = applyCommand(doc, { type: 'renameLayer', id: 'L1', name: '   ' });
    expect(r.ok).toBe(false);
    expect(r.doc).toBe(doc);
  });

  it('checks colours', () => {
    expect(applyCommand(createDocument(), { type: 'setLayerColor', id: 'L1', color: 'red' }).ok).toBe(false);
    expect(run(createDocument(), { type: 'setLayerColor', id: 'L1', color: '#abcdef' }).layers[0]?.color).toBe('#ABCDEF');
  });

  it('hides and locks layers', () => {
    const doc = run(
      createDocument(),
      { type: 'setLayerVisible', id: 'L1', visible: false },
      { type: 'setLayerLocked', id: 'L1', locked: true },
    );
    expect(doc.layers[0]).toMatchObject({ visible: false, locked: true });
  });

  it('moves layers and clamps the position', () => {
    let doc = run(createDocument(), { type: 'addLayer' }, { type: 'addLayer' });
    expect(doc.layers.map((l) => l.id)).toEqual(['L3', 'L2', 'L1']);
    doc = run(doc, { type: 'moveLayer', id: 'L3', toIndex: 99 });
    expect(doc.layers.map((l) => l.id)).toEqual(['L2', 'L1', 'L3']);
    doc = run(doc, { type: 'moveLayer', id: 'L1', toIndex: -4 });
    expect(doc.layers.map((l) => l.id)).toEqual(['L1', 'L2', 'L3']);
  });

  it('removes a layer and picks a new active one', () => {
    let doc = run(createDocument(), { type: 'addLayer' }, { type: 'addLayer' });
    doc = run(doc, { type: 'setActiveLayer', id: 'L1' }, { type: 'removeLayer', id: 'L1' });
    expect(doc.layers.map((l) => l.id)).toEqual(['L3', 'L2']);
    expect(doc.activeLayerId).toBe('L2');
  });

  it('keeps at least one layer', () => {
    const r = applyCommand(createDocument(), { type: 'removeLayer', id: 'L1' });
    expect(r.ok).toBe(false);
  });

  it('refuses commands for layers that do not exist', () => {
    for (const cmd of [
      { type: 'renameLayer', id: 'X', name: 'a' },
      { type: 'setLayerVisible', id: 'X', visible: false },
      { type: 'setActiveLayer', id: 'X' },
      { type: 'moveLayer', id: 'X', toIndex: 0 },
      { type: 'removeLayer', id: 'X' },
    ] as Command[]) {
      expect(applyCommand(createDocument(), cmd).ok).toBe(false);
    }
  });

  it('refuses unknown commands instead of crashing', () => {
    const r = applyCommand(createDocument(), { type: 'explode' } as unknown as Command);
    expect(r.ok).toBe(false);
  });
});
