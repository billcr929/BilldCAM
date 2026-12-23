// Runs the tracer off the main thread, so the app stays smooth while it works.

import type { Picture } from './image';
import { Tracer, type TraceResult, type TraceSettings } from './trace';
import type { Analysis } from './image';

export type ToWorker = { readonly kind: 'picture'; readonly picture: Picture } | { readonly kind: 'trace'; readonly settings: TraceSettings };
export type FromWorker =
  | { readonly kind: 'ready'; readonly analysis: Analysis }
  | { readonly kind: 'traced'; readonly result: TraceResult }
  | { readonly kind: 'failed'; readonly error: string };

let tracer: Tracer | null = null;

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const reply = (m: FromWorker) => self.postMessage(m);
  try {
    if (e.data.kind === 'picture') {
      tracer = new Tracer(e.data.picture);
      reply({ kind: 'ready', analysis: tracer.analysis });
    } else if (tracer) reply({ kind: 'traced', result: tracer.trace(e.data.settings) });
    else reply({ kind: 'failed', error: 'No picture' });
  } catch (err) {
    reply({ kind: 'failed', error: err instanceof Error ? err.message : String(err) });
  }
};
