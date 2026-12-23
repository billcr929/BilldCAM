// In the installed app, files go through the native side's dialogs. A stand-in
// for it here notes each call.

import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { askSavePath, openBytes, openFile, saveFiles, saveTo } from './platform';

const native = vi.hoisted(() => ({ calls: [] as [string, unknown][], answers: {} as Record<string, unknown> }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args: unknown) => {
    native.calls.push([cmd, args]);
    return native.answers[cmd];
  },
}));

const JOB = { name: 'BilldCAM job', extensions: ['billd'] };
const file = (name: string) => ({ name, text: `(${name})` });

beforeEach(() => {
  native.calls = [];
  native.answers = {};
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
});
afterEach(() => vi.unstubAllGlobals());

test('a job is saved where the user said', async () => {
  native.answers.ask_save = 'C:\\Jobs\\sign.billd';
  expect(await askSavePath('C:\\Jobs\\sign (recovered).billd', JOB)).toBe('C:\\Jobs\\sign.billd');
  await saveTo('C:\\Jobs\\sign.billd', 'text');
  expect(native.calls).toEqual([
    ['ask_save', { suggested: 'C:\\Jobs\\sign (recovered).billd', filters: [JOB] }],
    ['write_text_file', { path: 'C:\\Jobs\\sign.billd', contents: 'text' }],
  ]);
});

test('opening reads the picked file', async () => {
  native.answers = { ask_open: ['C:\\Jobs\\sign.billd'], read_text_file: 'text', read_binary_file: new Uint8Array([1, 2]).buffer };
  expect(await openFile(JOB)).toEqual({ path: 'C:\\Jobs\\sign.billd', text: 'text' });
  expect(await openBytes(JOB)).toEqual({ path: 'C:\\Jobs\\sign.billd', data: new Uint8Array([1, 2]) });
});

test('several G-code files go into the picked folder', async () => {
  native.answers.ask_folder = 'C:\\Cuts';
  expect(await saveFiles([file('a.tap'), file('b.tap')], JOB, 'Folder')).toBe('C:\\Cuts');
  expect(native.calls).toEqual([
    ['ask_folder', { title: 'Folder' }],
    ['write_text_file', { path: 'C:\\Cuts\\a.tap', contents: '(a.tap)' }],
    ['write_text_file', { path: 'C:\\Cuts\\b.tap', contents: '(b.tap)' }],
  ]);
});

test('cancelling reads and writes nothing', async () => {
  native.answers = { ask_open: [], ask_save: null, ask_folder: null };
  expect(await openFile(JOB)).toBeNull();
  expect(await askSavePath('a.billd', JOB)).toBeNull();
  expect(await saveFiles([file('a.tap')], JOB, '')).toBeNull();
  expect(await saveFiles([file('a.tap'), file('b.tap')], JOB, '')).toBeNull();
  expect(native.calls.map(([cmd]) => cmd)).toEqual(['ask_open', 'ask_save', 'ask_save', 'ask_folder']);
});
