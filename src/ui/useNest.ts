import { useEffect, useState } from 'react';
import { checkInput, type NestInput, type NestResult } from '../nest/engine';
import type { NestReply, NestRequest } from '../nest/worker';

export interface NestState {
  /** The best layout so far for exactly this input. */
  readonly result: NestResult | null;
  readonly searching: boolean;
  readonly error: string | null;
}

const IDLE: NestState = { result: null, searching: false, error: null };
/** Longest search, ms. The layout on screen can be used at any time before that. */
const BUDGET = 8000;

/** Search for the best layout in the background, starting over whenever the input changes. */
export function useNest(input: NestInput | string | null): NestState {
  const [state, setState] = useState<{ for: NestInput | string | null; s: NestState }>({ for: null, s: IDLE });
  useEffect(() => {
    if (input === null || typeof input === 'string' || checkInput(input)) return;
    let worker: Worker | null = null;
    // Typing a number changes the input a few times; wait for it to settle.
    const timer = setTimeout(() => {
      worker = new Worker(new URL('../nest/worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (e: MessageEvent<NestReply>) => {
        const m = e.data;
        setState({ for: input, s: m.kind === 'failed' ? { result: null, searching: false, error: m.error } : { result: m.result, searching: m.kind === 'better', error: null } });
      };
      worker.onerror = (e) => setState({ for: input, s: { result: null, searching: false, error: e.message || 'Nesting stopped' } });
      worker.postMessage({ input, budget: BUDGET } satisfies NestRequest);
    }, 200);
    return () => {
      clearTimeout(timer);
      worker?.terminate();
    };
  }, [input]);
  if (input === null) return IDLE;
  const bad = typeof input === 'string' ? input : checkInput(input);
  if (bad) return { ...IDLE, error: bad };
  // A layout for older settings is never shown as if it were for these.
  return state.for === input ? state.s : { ...IDLE, searching: true };
}
