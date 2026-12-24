// Runs the clean-up steps for a picture: one at a time, each in a worker of
// its own, so stopping one is simply ending its worker.

import { useEffect, useRef, useState } from 'react';
import type { Mask } from '../clean/cutout';
import type { FromCleaner, ToCleaner } from '../clean/worker';
import type { Picture } from '../trace/image';
import { cutoutModel } from './cutoutModel';

export type Cleaning =
  /** The background remover isn't on this computer yet. `canDownload` is false in a plain browser. */
  | { readonly step: 'ask'; readonly canDownload: boolean }
  /** Bytes so far, or null while a picked file is being checked. */
  | { readonly step: 'download'; readonly bytes: number | null }
  | { readonly step: 'cutout' }
  | { readonly step: 'upscale'; readonly part: number };

export function useCleaner(onError: (message: string) => void) {
  const [state, setState] = useState<Cleaning | null>(null);
  const worker = useRef<Worker | null>(null);
  /** Goes up when a job starts or is stopped: answers to an older one are dropped. */
  const job = useRef(0);
  const settle = useRef<((m: Mask | null) => void) | null>(null);
  const wanted = useRef<Picture | null>(null);

  const end = () => {
    worker.current?.terminate();
    worker.current = null;
    settle.current?.(null);
    settle.current = null;
    wanted.current = null;
    setState(null);
  };
  const cancel = () => {
    if (!settle.current && !worker.current) return;
    job.current++;
    cutoutModel().cancel();
    end();
  };
  useEffect(() => cancel, []);

  const run = (message: ToCleaner, move: Transferable[] = []) =>
    new Promise<FromCleaner>((resolve, reject) => {
      const made = new Worker(new URL('../clean/worker.ts', import.meta.url), { type: 'module' });
      worker.current = made;
      made.onmessage = (e: MessageEvent<FromCleaner>) => {
        if (e.data.kind === 'progress') return setState({ step: 'upscale', part: e.data.part });
        if (e.data.kind === 'failed') reject(new Error(e.data.error));
        else resolve(e.data);
      };
      made.onerror = (e) => reject(new Error(e.message));
      made.postMessage(message, move);
    });
  const picture = ({ width, height, data }: Picture): Picture => ({ width, height, data });

  /** Do one job; if it is stopped meanwhile, what comes of it is ignored. */
  const attempt = async (what: string, work: (going: () => boolean) => Promise<void>) => {
    const mine = ++job.current;
    const going = () => job.current === mine;
    try {
      await work(going);
    } catch (e) {
      if (!going()) return;
      end();
      onError(`${what}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const cut = () =>
    attempt('Could not remove the background', async (going) => {
      setState({ step: 'cutout' });
      const weights = await cutoutModel().read();
      if (!going()) return;
      const m = await run({ kind: 'cutout', picture: wanted.current!, weights }, [weights]);
      if (!going() || m.kind !== 'mask') return;
      const done = settle.current;
      settle.current = null;
      end();
      done?.(m.mask);
    });

  const get = (how: (going: () => boolean) => Promise<boolean>) =>
    attempt('Could not get the background remover', async (going) => {
      const got = await how(going);
      if (!going()) return;
      if (got) await cut();
      else end();
    });

  return {
    state,
    cancel,
    /** The mask, or null if it was stopped or failed. Asks for the download first if it is needed. */
    cutOut: (p: Picture) => {
      cancel();
      wanted.current = picture(p);
      return new Promise<Mask | null>((resolve) => {
        settle.current = resolve;
        void attempt('Could not remove the background', async (going) => {
          const ready = await cutoutModel().ready();
          if (!going()) return;
          if (ready) await cut();
          else setState({ step: 'ask', canDownload: cutoutModel().download !== null });
        });
      });
    },
    download: () =>
      void get(async (going) => {
        setState({ step: 'download', bytes: 0 });
        return cutoutModel().download!((bytes) => going() && setState({ step: 'download', bytes }));
      }),
    addFile: () =>
      void get(async () => {
        setState({ step: 'download', bytes: null });
        return cutoutModel().add();
      }),
    upscale: async (p: Picture): Promise<Picture | null> => {
      cancel();
      let done: Picture | null = null;
      await attempt('Could not upscale', async (going) => {
        setState({ step: 'upscale', part: 0 });
        const m = await run({ kind: 'upscale', picture: picture(p) });
        if (!going() || m.kind !== 'picture') return;
        end();
        done = m.picture;
      });
      return done;
    },
  };
}
