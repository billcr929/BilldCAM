// Works out toolpaths outside the window's own thread, so the app stays quick.

import { BackgroundCarver } from '../relief/runner';
import { PlanHost } from './host';
import type { FromPlanner, ToPlanner } from './messages';

const out = self as unknown as { postMessage(m: FromPlanner, hand: Transferable[]): void };
const host = new PlanHost(
  (m, hand = []) => out.postMessage(m, hand),
  (onResult, onProgress) => new BackgroundCarver(onResult, onProgress),
);
self.onmessage = (e: MessageEvent<ToPlanner>) => host.hear(e.data);
