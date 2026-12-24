// The app's side of the background worker (see worker.ts). Finished toolpaths
// are kept, so undoing a change brings them straight back.

import type { Simulated, SimRun } from '../simulateJob';
import type { CarveResult } from './job';
import type { Mesh } from './drop';
import { packJob, packResult, unpackResult, type FromWorker, type ToWorker } from './messages';
import { carveNow, damaged, type CarveRequest, type Carver } from './plan';
import { meshOf, placeMesh } from './place';

const newWorker = () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });

/** One question, one answer. */
function ask<K extends FromWorker['kind']>(m: ToWorker, kind: K, hand: Transferable[]): Promise<Extract<FromWorker, { kind: K }> | string> {
  return new Promise((resolve) => {
    const w = newWorker();
    const end = (r: Extract<FromWorker, { kind: K }> | string) => {
      w.terminate();
      resolve(r);
    };
    w.onmessage = (e: MessageEvent<FromWorker>) => {
      if (e.data.kind === kind) end(e.data as Extract<FromWorker, { kind: K }>);
      else if (e.data.kind === 'failed') end(e.data.text);
    };
    w.onerror = (e) => end(e.message || 'Ran out of memory');
    w.postMessage(m, hand);
  });
}

/** Read an STL file, or say why it can't be. */
export async function loadStl(data: ArrayBuffer): Promise<{ mesh: Mesh; notes: readonly string[] } | string> {
  return ask({ kind: 'stl', data }, 'stl', [data]);
}

/** Its G-code is written over there too: a large carving's runs to a million lines. */
export async function simulateInBackground({ grid, job, machine, zero }: SimRun): Promise<Simulated | string> {
  const packed = job && packJob(job);
  return ask({ kind: 'simulate', grid, job: packed, machine, zero }, 'simulated', [grid.h.buffer, ...(packed?.moves.flatMap((m) => [m.at.buffer, m.kinds.buffer]) ?? [])]);
}

const KEEP = 12;

/** Works 3D toolpaths out in the background, dropping work a newer change has made pointless. */
export class BackgroundCarver {
  private readonly kept = new Map<string, CarveResult>();
  private worker: Worker | null = null;
  /** The request being worked on, and the one it is for now. */
  private running: CarveRequest | null = null;
  private wanted: CarveRequest | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** How far along the toolpath being worked out is, 0 to 1, by key. */
  private at: { key: string; done: number } | null = null;

  /** `onResult` when a toolpath is ready, `onProgress` while one is under way. */
  constructor(
    private readonly onResult: () => void,
    private readonly onProgress: (done: number) => void,
  ) {}

  readonly carver: Carver = (r) => {
    const out = r.ops.map((o) => {
      const got = this.kept.get(o.key);
      if (got) {
        // Used just now: keep it longest.
        this.kept.delete(o.key);
        this.kept.set(o.key, got);
      }
      return got ?? null;
    });
    this.want(out.includes(null) ? r : null);
    return out;
  };

  /** For saving other sheets and stock: what is ready, and the rest worked out on the spot. */
  readonly atOnce: Carver = (r) => {
    const out = r.ops.map((o) => this.kept.get(o.key) ?? null);
    return out.includes(null) ? carveNow(r) : out;
  };

  /** Stop, until something is asked for again. */
  halt() {
    this.want(null);
  }

  private want(r: CarveRequest | null) {
    this.wanted = r;
    clearTimeout(this.timer);
    const missing = (q: CarveRequest) => q.ops.find((o) => !this.kept.has(o.key))?.key;
    // Still busy with something this job needs: let it carry on.
    if (this.running && r && missing(r) === (this.at?.key ?? missing(this.running))) return;
    if (!r) return this.stop();
    // Wait for a pause in the typing or dragging.
    this.timer = setTimeout(() => this.start(), 200);
  }

  private stop() {
    this.worker?.terminate();
    this.worker = null;
    this.running = null;
    this.at = null;
  }

  private start() {
    this.stop();
    const r = this.wanted;
    if (!r) return;
    const bad = damaged(r);
    if (bad) {
      r.ops.forEach((o, i) => this.keep(o.key, bad[i]!));
      return this.onResult();
    }
    this.running = r;
    this.onProgress(0);
    const w = (this.worker = newWorker());
    const fail = (text: string) => {
      r.ops.forEach((o) => {
        if (!this.kept.has(o.key)) this.keep(o.key, { moves: [], problem: { kind: 'text', text: `Could not be calculated: ${text}` } });
      });
      this.stop();
      this.onResult();
    };
    w.onmessage = (e: MessageEvent<FromWorker>) => {
      if (w !== this.worker) return;
      const m = e.data;
      if (m.kind === 'progress') {
        this.at = m;
        this.onProgress(m.done);
      } else if (m.kind === 'carved') {
        this.at = null;
        this.keep(m.key, unpackResult(m.result));
        this.onProgress(0);
        this.onResult();
      } else if (m.kind === 'failed') fail(m.text);
      else if (m.kind === 'finished') {
        this.stop();
        if (this.wanted?.ops.some((o) => !this.kept.has(o.key))) this.start();
      }
    };
    w.onerror = (e) => fail(e.message || 'ran out of memory');
    const meshes = r.reliefs.map((x, i) => placeMesh(x, meshOf(x)!, r.tops[i]!));
    const known = r.ops.filter((o) => this.kept.has(o.key)).map((o) => [o.key, packResult(this.kept.get(o.key)!)] as const);
    w.postMessage({ kind: 'carve', stock: r.stock, meshes, ops: r.ops, known } satisfies ToWorker, [...meshes.flatMap((m) => [m.verts.buffer]), ...known.flatMap(([, p]) => [p.at.buffer, p.kinds.buffer])]);
  }

  private keep(key: string, r: CarveResult) {
    this.kept.set(key, r);
    const need = new Set(this.wanted?.ops.map((o) => o.key));
    for (const k of [...this.kept.keys()]) {
      if (this.kept.size <= KEEP) break;
      if (!need.has(k)) this.kept.delete(k);
    }
  }
}
