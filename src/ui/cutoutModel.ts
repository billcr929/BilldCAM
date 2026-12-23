// The background remover's downloaded file: a file in BilldCAM's own folder,
// or the browser's storage when it runs in a plain browser.

import { CUTOUT_FILE } from '../clean/model';
import { isTauri, openBytes, tauri } from './platform';

export interface CutoutModel {
  ready(): Promise<boolean>;
  read(): Promise<ArrayBuffer>;
  /** False if it was cancelled. Null where the page can't download it. */
  readonly download: ((onBytes: (n: number) => void) => Promise<boolean>) | null;
  /** Take a copy from a file the user picks. False if they picked none. */
  add(): Promise<boolean>;
  cancel(): void;
}

const FILTER = { name: 'ONNX model', extensions: ['onnx'] };

const installed: CutoutModel = {
  ready: async () => (await tauri()).invoke<boolean>('model_ready'),
  read: async () => (await tauri()).invoke<ArrayBuffer>('model_read'),
  download: async (onBytes) => {
    const { Channel, invoke } = await import('@tauri-apps/api/core');
    const onProgress = new Channel<number>();
    onProgress.onmessage = onBytes;
    return invoke<boolean>('model_download', { onProgress });
  },
  add: async () => {
    const { invoke } = await tauri();
    const [path] = await invoke<string[]>('ask_open', { filters: [FILTER], multiple: false });
    return path !== undefined && invoke<boolean>('model_add', { path });
  },
  cancel: () => void tauri().then(({ invoke }) => invoke('model_cancel')),
};

const STORE = 'billdcam.models.v1';
const KEY = `/${CUTOUT_FILE.sha256}`;
const inBrowser: CutoutModel = {
  ready: async () => (await (await caches.open(STORE)).match(KEY)) !== undefined,
  read: async () => (await (await caches.open(STORE)).match(KEY))!.arrayBuffer(),
  // GitHub doesn't let other pages fetch its files.
  download: null,
  add: async () => {
    const file = await openBytes(FILTER);
    if (!file) return false;
    const hash = file.data.length === CUTOUT_FILE.bytes ? new Uint8Array(await crypto.subtle.digest('SHA-256', file.data)) : [];
    if (Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('') !== CUTOUT_FILE.sha256) throw new Error('That isn’t the right file');
    await (await caches.open(STORE)).put(KEY, new Response(file.data));
    return true;
  },
  cancel: () => {},
};

export const cutoutModel = (): CutoutModel => (isTauri() ? installed : inBrowser);
