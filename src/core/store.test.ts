import { describe, expect, it, vi } from 'vitest';
import { DocumentStore } from './store';
import { createDocument } from './model';

describe('DocumentStore', () => {
  it('hands out a frozen document so views cannot edit it directly', () => {
    const store = new DocumentStore();
    const doc = store.getDocument();
    expect(() => {
      (doc as { units: string }).units = 'mm';
    }).toThrow();
    expect(() => {
      (doc.layers[0] as { name: string }).name = 'hacked';
    }).toThrow();
  });

  it('tells subscribers about changes', () => {
    const store = new DocumentStore();
    const seen = vi.fn();
    const stop = store.subscribe(seen);
    store.dispatch({ type: 'addLayer' });
    expect(seen).toHaveBeenCalledTimes(1);
    stop();
    store.dispatch({ type: 'addLayer' });
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('returns the error and changes nothing when a command is refused', () => {
    const store = new DocumentStore();
    const before = store.getDocument();
    expect(store.dispatch({ type: 'removeLayer', id: 'L1' })).toMatch(/at least one layer/);
    expect(store.getDocument()).toBe(before);
    expect(store.canUndo()).toBe(false);
  });

  it('undoes and redoes', () => {
    const store = new DocumentStore();
    store.dispatch({ type: 'addLayer' });
    store.dispatch({ type: 'renameLayer', id: 'L2', name: 'Text' });
    store.undo();
    expect(store.getDocument().layers[0]?.name).toBe('Layer 2');
    store.undo();
    expect(store.getDocument().layers).toHaveLength(1);
    expect(store.canUndo()).toBe(false);
    store.redo();
    store.redo();
    expect(store.getDocument().layers[0]?.name).toBe('Text');
    expect(store.canRedo()).toBe(false);
  });

  it('a new change clears redo', () => {
    const store = new DocumentStore();
    store.dispatch({ type: 'addLayer' });
    store.undo();
    store.dispatch({ type: 'setUnits', units: 'mm' });
    expect(store.canRedo()).toBe(false);
  });

  it('does not make undo steps for show/hide or active layer', () => {
    const store = new DocumentStore();
    store.dispatch({ type: 'setLayerVisible', id: 'L1', visible: false });
    store.dispatch({ type: 'setActiveLayer', id: 'L1' });
    expect(store.canUndo()).toBe(false);
  });

  it('undo keeps the current show/hide state', () => {
    const store = new DocumentStore();
    store.dispatch({ type: 'renameLayer', id: 'L1', name: 'Outline' });
    store.dispatch({ type: 'setLayerVisible', id: 'L1', visible: false });
    store.undo();
    expect(store.getDocument().layers[0]).toMatchObject({ name: 'Layer 1', visible: false });
  });

  it('tracks unsaved changes', () => {
    const store = new DocumentStore();
    expect(store.isDirty()).toBe(false);
    store.dispatch({ type: 'addLayer' });
    expect(store.isDirty()).toBe(true);
    store.markSaved();
    expect(store.isDirty()).toBe(false);
    store.replace(createDocument('mm'));
    expect(store.isDirty()).toBe(false);
    expect(store.canUndo()).toBe(false);
    store.replace(createDocument('mm'), true);
    expect(store.isDirty()).toBe(true);
  });
});
