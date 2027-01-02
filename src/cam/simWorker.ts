// Reads G-code and runs through it once outside the window's own thread:
// a long file takes many seconds of both.

import type { Units } from '../core/units';
import { readGcode, type GcodeMotion } from './gcode';
import { Playback, type FirstRun, type PlaybackFile } from './playback';
import type { SimGrid } from './sim';

export type ToSim =
  | { readonly kind: 'read'; readonly files: readonly { readonly text: string; readonly assume: Units; readonly name: string }[] }
  | { readonly kind: 'run'; readonly grid: SimGrid; readonly files: readonly PlaybackFile[] };
export type FromSim =
  | { readonly kind: 'at'; readonly done: number }
  | { readonly kind: 'read'; readonly motions: readonly GcodeMotion[] }
  | { readonly kind: 'run'; readonly ran: FirstRun }
  | { readonly kind: 'failed'; readonly text: string };

const say = (m: FromSim, hand: Transferable[] = []) => (self as unknown as { postMessage(m: FromSim, t: Transferable[]): void }).postMessage(m, hand);

let last = 0;
const at = (done: number) => {
  if (performance.now() - last < 100) return;
  last = performance.now();
  say({ kind: 'at', done });
};

self.onmessage = (e: MessageEvent<ToSim>) => {
  const m = e.data;
  try {
    if (m.kind === 'read') {
      const motions = m.files.map((f, i) => readGcode(f.text, f.assume, f.name, (done) => at((i + done) / m.files.length)));
      say({ kind: 'read', motions }, motions.flatMap((x) => [x.path.buffer, x.speed.buffer, x.line.buffer, x.tool.buffer]));
    } else {
      const { ran } = new Playback(m.grid, m.files, { at });
      say({ kind: 'run', ran }, ran.kept.map((k) => k.h.buffer));
    }
  } catch (err) {
    say({ kind: 'failed', text: err instanceof Error ? err.message : String(err) });
  }
};
