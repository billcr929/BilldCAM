import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createDocument } from '../core/model';
import { parseRecovery, recoveredPath, recoveryPath, serializeRecovery } from '../core/recovery';
import { DocumentStore } from '../core/store';
import { Autosaver, type AutosaveBackend } from './autosave';

let copy: string | null;
let writes: number;
let fail: boolean;
const backend: AutosaveBackend = {
  write: async (text) => {
    if (fail) throw new Error('disk full');
    writes++;
    copy = text;
  },
  clear: async () => {
    copy = null;
  },
  left: async () => [],
  discard: async () => {},
};

beforeEach(() => {
  vi.useFakeTimers();
  copy = null;
  writes = 0;
  fail = false;
});
afterEach(() => vi.useRealTimers());

function setup() {
  const store = new DocumentStore();
  const autosave = new Autosaver(store, backend);
  const edit = () => expect(store.dispatch({ type: 'setUnits', units: store.getDocument().units === 'in' ? 'mm' : 'in' })).toBeNull();
  return { store, autosave, edit };
}

test('writes a copy a second after the last edit, with the job and its path', async () => {
  const { store, autosave, edit } = setup();
  autosave.jobPath = 'C:\\Jobs\\coaster.billd';
  edit();
  await vi.advanceTimersByTimeAsync(900);
  expect(writes).toBe(0);
  await vi.advanceTimersByTimeAsync(200);
  expect(writes).toBe(1);
  expect(parseRecovery(copy!)).toEqual(store.getDocument());
  expect(recoveryPath(copy!)).toBe('C:\\Jobs\\coaster.billd');
});

test('keeps writing during non-stop editing', async () => {
  const { edit } = setup();
  for (let i = 0; i < 24; i++) {
    edit();
    await vi.advanceTimersByTimeAsync(500);
  }
  expect(writes).toBeGreaterThanOrEqual(2);
});

test('Save, New and Open drop the copy', async () => {
  const { store, autosave, edit } = setup();
  edit();
  await autosave.flush();
  expect(copy).not.toBeNull();
  store.markSaved();
  await vi.advanceTimersByTimeAsync(1100);
  expect(copy).toBeNull();
  edit();
  await autosave.flush();
  expect(copy).not.toBeNull();
  store.replace(createDocument());
  await vi.advanceTimersByTimeAsync(1100);
  expect(copy).toBeNull();
});

test('an edit made while the file is being saved keeps its copy', async () => {
  const { store, autosave, edit } = setup();
  edit();
  const saved = store.getDocument();
  edit();
  store.markSaved(saved);
  expect(store.isDirty()).toBe(true);
  await autosave.flush();
  expect(parseRecovery(copy!)).toEqual(store.getDocument());
});

test('recovered work counts as unsaved and gets its own copy', async () => {
  const { store, autosave } = setup();
  const doc = createDocument();
  store.replace(doc, true);
  expect(store.isDirty()).toBe(true);
  expect(await autosave.flush()).toBe(true);
  expect(parseRecovery(copy!)).toEqual(doc);
});

test('a failed write is reported once and tried again', async () => {
  const { autosave, edit } = setup();
  const errors: string[] = [];
  autosave.onError = (m) => errors.push(m);
  fail = true;
  edit();
  expect(await autosave.flush()).toBe(false);
  expect(await autosave.flush()).toBe(false);
  expect(errors).toEqual(['Autosave failed: disk full']);
  fail = false;
  expect(await autosave.flush()).toBe(true);
  expect(copy).not.toBeNull();
});

test('a damaged copy is refused with a plain message', () => {
  expect(recoveryPath('{"format":"billd')).toBeUndefined();
  expect(() => parseRecovery('null')).toThrow('The autosave copy is damaged');
  expect(recoveryPath(serializeRecovery(createDocument(), null))).toBeNull();
});

test('a recovered job is never suggested under its original name', () => {
  expect(recoveredPath('C:\\Jobs\\coaster.billd')).toBe('C:\\Jobs\\coaster (recovered).billd');
  expect(recoveredPath('C:\\Jobs\\coaster (recovered).billd')).toBe('C:\\Jobs\\coaster (recovered).billd');
  expect(recoveredPath(null)).toBe('Untitled (recovered).billd');
});
