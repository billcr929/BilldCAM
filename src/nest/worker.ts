// Runs the nester off the page's own thread, so the app stays quick while it searches.

import { checkLayout, nest, type NestInput, type NestResult } from './engine';

export interface NestRequest {
  readonly input: NestInput;
  /** Longest it may search, ms. */
  readonly budget: number;
}

export type NestReply =
  | { readonly kind: 'better' | 'done'; readonly result: NestResult }
  | { readonly kind: 'failed'; readonly error: string };

const post = (m: NestReply) => (self as unknown as { postMessage(m: NestReply): void }).postMessage(m);

self.onmessage = (e: MessageEvent<NestRequest>) => {
  const { input, budget } = e.data;
  const until = Date.now() + budget;
  const send = (kind: 'better' | 'done', result: NestResult) => {
    // No layout reaches the job without passing the check.
    const bad = checkLayout(input, result);
    if (bad) throw new Error(bad);
    post({ kind, result });
  };
  try {
    send('done', nest(input, () => Date.now() > until, (r) => send('better', r)));
  } catch (err) {
    post({ kind: 'failed', error: err instanceof Error ? err.message : String(err) });
  }
};
