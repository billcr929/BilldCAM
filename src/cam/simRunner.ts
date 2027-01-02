// The simulator screen's side of its worker (see simWorker.ts).

import type { GcodeMotion } from './gcode';
import { Playback, type PlaybackFile } from './playback';
import type { SimGrid } from './sim';
import type { FromSim, ToSim } from './simWorker';

type At = (done: number) => void;

/** One question to a worker of its own. Stopping it with `signal` rejects with an AbortError. */
function ask<K extends 'read' | 'run'>(m: Extract<ToSim, { kind: K }>, at: At, signal: AbortSignal): Promise<Extract<FromSim, { kind: K }>> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const w = new Worker(new URL('./simWorker.ts', import.meta.url), { type: 'module' });
    const stop = () => {
      w.terminate();
      reject(signal.reason);
    };
    const end = () => {
      signal.removeEventListener('abort', stop);
      w.terminate();
    };
    signal.addEventListener('abort', stop);
    w.onmessage = (e: MessageEvent<FromSim>) => {
      const r = e.data;
      if (r.kind === 'at') return at(r.done);
      end();
      if (r.kind === 'failed') reject(new Error(r.text));
      else resolve(r as Extract<FromSim, { kind: K }>);
    };
    w.onerror = (e) => {
      end();
      reject(new Error(e.message || 'Ran out of memory'));
    };
    w.postMessage(m);
  });
}

export const readInBackground = async (files: Extract<ToSim, { kind: 'read' }>['files'], at: At, signal: AbortSignal): Promise<readonly GcodeMotion[]> =>
  files.length ? (await ask({ kind: 'read', files }, at, signal)).motions : [];

/** Ready to play, with the first run through the job done in the background. */
export async function playInBackground(grid: SimGrid, files: readonly PlaybackFile[], at: At, signal: AbortSignal): Promise<Playback> {
  const { ran } = await ask({ kind: 'run', grid, files }, at, signal);
  return new Playback(grid, files, { ran });
}
