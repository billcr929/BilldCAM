// Files on the user's PC. In the installed app (Tauri) this uses the system's
// open and save dialogs; in a plain browser (development and the browser
// tests) it falls back to downloads and a file picker.

import type { AutosaveBackend } from './autosave';

export interface TextFile {
  readonly name: string;
  readonly text: string;
}

export const isTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export async function tauri() {
  const [{ invoke }, dialog] = await Promise.all([import('@tauri-apps/api/core'), import('@tauri-apps/plugin-dialog')]);
  return { invoke, dialog };
}

function download(f: TextFile) {
  const url = URL.createObjectURL(new Blob([f.text], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = f.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const join = (dir: string, name: string) => (/[\\/]$/.test(dir) ? dir + name : `${dir}${dir.includes('\\') ? '\\' : '/'}${name}`);
const baseName = (path: string) => path.split(/[\\/]/).pop() ?? path;

/**
 * Save text files. One file: a save dialog. Several: pick a folder and they all
 * go into it. Returns where they went, or null if the user cancelled.
 */
export async function saveFiles(files: readonly TextFile[], filter: { name: string; extensions: string[] }, folderTitle: string): Promise<string | null> {
  if (!isTauri()) {
    files.forEach(download);
    return files.map((f) => f.name).join(', ');
  }
  const { invoke, dialog } = await tauri();
  if (files.length === 1) {
    const path = await dialog.save({ defaultPath: files[0]!.name, filters: [filter] });
    if (!path) return null;
    await invoke('write_text_file', { path, contents: files[0]!.text });
    return baseName(path);
  }
  const dir = await dialog.open({ directory: true, title: folderTitle });
  if (!dir || Array.isArray(dir)) return null;
  for (const f of files) await invoke('write_text_file', { path: join(dir, f.name), contents: f.text });
  return dir;
}

/** Save one file to a known path (Save after the first Save as). */
export async function saveTo(path: string, text: string): Promise<void> {
  if (!isTauri()) return download({ name: baseName(path), text });
  const { invoke } = await tauri();
  await invoke('write_text_file', { path, contents: text });
}

/** Ask where to save a job; returns the path, or null if cancelled. In a browser, the file name. */
export async function askSavePath(defaultName: string, filter: { name: string; extensions: string[] }): Promise<string | null> {
  if (!isTauri()) return defaultName;
  const { dialog } = await tauri();
  return dialog.save({ defaultPath: defaultName, filters: [filter] });
}

/** Ask for a file to open; returns its path (or name) and text, or null if cancelled. */
export async function openFile(filter: { name: string; extensions: string[] }): Promise<{ path: string; text: string } | null> {
  return pickFile(filter, async (f, name) => ({ path: name, text: await f.text() }), async (path, invoke) => ({ path, text: await invoke<string>('read_text_file', { path }) }));
}

/** The same for a file that may not be text. */
export async function openBytes(filter: { name: string; extensions: string[] }): Promise<{ path: string; data: Uint8Array<ArrayBuffer> } | null> {
  return pickFile(
    filter,
    async (f, name) => ({ path: name, data: new Uint8Array(await f.arrayBuffer()) }),
    async (path, invoke) => ({ path, data: new Uint8Array(await invoke<ArrayBuffer>('read_binary_file', { path })) }),
  );
}

type Invoke = <T>(cmd: string, args: Record<string, unknown>) => Promise<T>;

async function pickFile<R>(filter: { name: string; extensions: string[] }, fromBrowser: (f: File, name: string) => Promise<R>, fromDisk: (path: string, invoke: Invoke) => Promise<R>): Promise<R | null> {
  if (!isTauri()) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = filter.extensions.map((e) => '.' + e).join(',');
      // Kept on the page while the chooser is up: a loose input can be garbage collected, and then no chooser opens.
      input.hidden = true;
      document.body.append(input);
      input.oncancel = () => {
        input.remove();
        resolve(null);
      };
      input.onchange = async () => {
        const f = input.files?.[0];
        input.remove();
        resolve(f ? await fromBrowser(f, f.name) : null);
      };
      input.click();
    });
  }
  const { invoke, dialog } = await tauri();
  const path = await dialog.open({ multiple: false, filters: [filter] });
  if (!path || Array.isArray(path)) return null;
  return fromDisk(path, invoke);
}

/**
 * With unsaved work, stop the window from closing and `ask` what to do. A
 * browser only allows its own question, so there it asks that instead.
 * Returns how to stop listening.
 */
export function onWindowClose(isUnsaved: () => boolean, ask: () => void): () => void {
  if (!isTauri()) {
    const leaving = (e: BeforeUnloadEvent) => {
      if (isUnsaved()) e.preventDefault();
    };
    window.addEventListener('beforeunload', leaving);
    return () => window.removeEventListener('beforeunload', leaving);
  }
  const listening = import('@tauri-apps/api/window').then((w) =>
    w.getCurrentWindow().onCloseRequested((e) => {
      if (!isUnsaved()) return;
      e.preventDefault();
      ask();
    }),
  );
  return () => void listening.then((stop) => stop());
}

/** Close the window without asking. */
export async function closeWindow(): Promise<void> {
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  await getCurrentWindow().destroy();
}

/** The file the Fusion add-in started the app with, or null. */
export async function sentFile(): Promise<{ path: string; text: string } | null> {
  if (!isTauri()) return null;
  const { invoke } = await tauri();
  const path = await invoke<string | null>('sent_file');
  return path ? { path, text: await invoke<string>('read_text_file', { path }) } : null;
}

/** Put the add-in into Fusion's own folder. Returns where it went. */
export async function installFusionAddin(): Promise<string> {
  if (!isTauri()) throw new Error('Only the installed app can do this');
  const { invoke } = await tauri();
  return invoke<string>('install_fusion_addin');
}

/** Takes what an AI asks for and answers it. */
export type AiHandler = (tool: string, args: unknown) => Promise<unknown>;

/**
 * Let AI apps on this computer reach this window. Returns this program's path,
 * for setting them up, and how to stop. In a browser there is no program for
 * them to start; the browser tests stand in for one with an event.
 */
export async function startAi(handle: AiHandler): Promise<{ program: string; stop(): Promise<void> }> {
  if (!isTauri()) {
    const onCall = (e: Event) => {
      const { tool, args, reply } = (e as CustomEvent<{ tool: string; args: unknown; reply(answer: unknown): void }>).detail;
      void handle(tool, args).then(reply);
    };
    window.addEventListener('billdcam-ai-call', onCall);
    return { program: 'BilldCAM', stop: async () => window.removeEventListener('billdcam-ai-call', onCall) };
  }
  const { invoke } = await tauri();
  const { listen } = await import('@tauri-apps/api/event');
  const unlisten = await listen<{ id: number; tool: string; args: unknown }>('ai-call', ({ payload: { id, tool, args } }) => {
    void handle(tool, args).then((answer) => invoke('ai_reply', { id, answer }));
  });
  try {
    // The page may have been loaded again with the last one's connection still open.
    await invoke('ai_stop');
    const program = await invoke<string>('ai_start');
    return {
      program,
      stop: async () => {
        await invoke('ai_stop');
        unlisten();
      },
    };
  } catch (e) {
    unlisten();
    throw e;
  }
}

export { baseName };

/** Autosave copies: files in BilldCAM's own folder, or browser storage when it runs in a plain browser. */
export function autosaveBackend(): AutosaveBackend {
  if (!isTauri()) return browserAutosave();
  const call = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => (await tauri()).invoke<T>(command, args);
  return {
    write: (contents) => call('autosave_write', { contents }),
    clear: () => call('autosave_clear'),
    left: () => call('autosave_left'),
    discard: (id) => call('autosave_discard', { id }),
  };
}

function browserAutosave(): AutosaveBackend {
  const PREFIX = 'billdcam.autosave.v1.';
  const own = PREFIX + crypto.randomUUID();
  // Held until the page goes away, like the lock file of the installed app.
  void navigator.locks.request(own, () => new Promise(() => {}));
  return {
    write: async (text) => localStorage.setItem(own, JSON.stringify({ modified: Date.now(), text })),
    clear: async () => localStorage.removeItem(own),
    left: async () => {
      const running = new Set((await navigator.locks.query()).held?.map((l) => l.name));
      return Object.keys(localStorage)
        .filter((k) => k.startsWith(PREFIX) && k !== own && !running.has(k))
        .map((k) => ({ id: k, ...(JSON.parse(localStorage.getItem(k)!) as { modified: number; text: string }) }))
        .sort((a, b) => b.modified - a.modified);
    },
    discard: async (id) => localStorage.removeItem(id),
  };
}
