// The app's side of the planning worker. It sends each new version of the job,
// holds the last plan that came back, and gives out answers that take a while.

import type { BilldDocument, Toolpath } from '../../core/model';
import type { CamPlan, PlannedRow } from '../plan';
import type { GcodeFile } from '../post';
import { PlanUnpacker, type FilesAsked, type FromPlanner, type ToPlanner } from './messages';
import { diff } from './patch';

/** A line to a worker. */
export interface Line {
  send(m: ToPlanner): void;
  close(): void;
}
/** Starts a worker. `hear` gets what it says; `lost` is called if it breaks down. */
export type Connect = (hear: (m: FromPlanner) => void, lost: (why: string) => void) => Line;

export interface PlannerState {
  /** The last plan, brought up to date with the job's list of toolpaths. Null before there is any. */
  readonly plan: CamPlan | null;
  /**
   * `busy`: toolpaths are being worked out, and those in `plan` may be from before the last edit.
   * `stopped`: they were cancelled, or it went wrong.
   */
  readonly status: 'ready' | 'busy' | 'stopped';
  readonly at: number;
  readonly of: number;
  /** Why it went wrong. */
  readonly error: string | null;
  /** How far along the 3D toolpath being worked out is, 0 to 1. */
  readonly carving: number;
}

/** How long Cancel waits for a worker in the middle of something before ending it, ms. */
const PATIENCE = 1000;

interface Waiting {
  /** True when a survey will do: the stock and what there is to cut, without toolpaths. */
  readonly early: boolean;
  readonly go: (plan: CamPlan | null) => void;
}

export class Planner {
  private line: Line | null = null;
  private unpacker = new PlanUnpacker();
  /** The job the worker has. */
  private there: BilldDocument | null = null;
  private seq = 0;
  /** Jobs whose plan hasn't come back, by number. */
  private sent = new Map<number, BilldDocument>();
  /** The job wanted now, and which opened file it is a version of. */
  private job: BilldDocument | null = null;
  private epoch: unknown = null;
  /** The last plan (or survey), and the job it is for. */
  private last: { readonly plan: CamPlan; readonly doc: BilldDocument; readonly early: boolean } | null = null;
  private waiting: Waiting[] = [];
  private answers = new Map<number, (r: never) => void>();
  private asked = 0;
  /** The inlay question not answered yet. The worker drops it for a newer one. */
  private inlayAsked = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private listeners = new Set<() => void>();
  private now: PlannerState = { plan: null, status: 'ready', at: 0, of: 0, error: null, carving: 0 };

  constructor(private readonly connect: Connect) {}

  readonly state = (): PlannerState => this.now;
  readonly subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };

  private set(s: Partial<PlannerState>) {
    this.now = { ...this.now, ...s };
    for (const l of this.listeners) l();
  }

  /** Plan this job. `epoch` changes when another file is opened: nothing of the last one is shown for it. */
  want(doc: BilldDocument, epoch: unknown = null) {
    if (doc === this.job) return;
    if (epoch !== this.epoch) this.last = null;
    this.epoch = epoch;
    this.job = doc;
    if (!doc.stock) {
      this.last = null;
      this.settle(true, null);
      return this.set({ plan: null, status: 'ready', error: null });
    }
    this.start(doc);
  }

  private start(doc: BilldDocument) {
    clearTimeout(this.timer);
    const seq = ++this.seq;
    this.sent.set(seq, doc);
    this.line ??= this.open();
    this.line.send({ kind: 'job', seq, patch: diff(this.there, doc) });
    this.there = doc;
    this.set({ plan: this.last && caughtUp(this.last.plan, doc), status: 'busy', at: 0, of: 0, error: null });
  }

  /** Work it out after all. */
  readonly resume = () => {
    if (this.now.status === 'stopped' && this.job?.stock) this.start(this.job);
  };

  readonly cancel = () => {
    if (!this.line) return;
    this.line.send({ kind: 'cancel' });
    clearTimeout(this.timer);
    // It only listens between toolpaths. Ending it forgets what it remembered, so it gets a moment first.
    this.timer = setTimeout(() => this.drop(), PATIENCE);
    this.stopped(null);
  };

  /** Old toolpaths aren't shown for a job they may not fit. */
  private stopped(error: string | null) {
    this.last = null;
    this.settle(true, null);
    this.giveUp();
    const plan = this.now.plan;
    this.set({ status: 'stopped', error, carving: 0, plan: plan && this.job ? { ...plan, rows: this.job.toolpaths.map((t) => blank(t)), proposals: [] } : null });
  }

  private giveUp() {
    const left = [...this.answers.values()] as ((r: null) => void)[];
    this.answers.clear();
    for (const go of left) go(null);
  }

  private drop() {
    clearTimeout(this.timer);
    this.line?.close();
    this.line = null;
    this.there = null;
    this.sent.clear();
    this.unpacker = new PlanUnpacker();
  }

  /** End the worker for good. */
  readonly close = () => {
    this.drop();
    this.settle(true, null);
    this.giveUp();
    this.job = null;
  };

  private open(): Line {
    const line: Line = this.connect(
      (m) => line === this.line && this.hear(m),
      (why) => line === this.line && this.failed(why),
    );
    return line;
  }

  private failed(why: string) {
    // It may be out of memory: start with a new one next time.
    this.drop();
    this.stopped(`Could not be calculated: ${why}`);
  }

  private hear(m: FromPlanner) {
    switch (m.kind) {
      case 'at':
        if (m.seq === this.seq && this.now.status !== 'stopped') this.set({ at: m.at, of: m.of });
        return;
      case 'carving':
        return this.set({ carving: m.done });
      case 'survey':
      case 'plan': {
        // Read even when it is too old: the worker counts on the app having what is in it.
        const doc = this.sent.get(m.seq);
        if (!doc) return;
        const plan = this.unpacker.unpack(m.plan, doc);
        for (const k of this.sent.keys()) if (k < m.seq) this.sent.delete(k);
        if (m.seq !== this.seq || doc !== this.job || this.now.status === 'stopped') return;
        const early = m.kind === 'survey';
        // The toolpaths of the plan before stay on screen until the new ones come.
        const shown = early ? { ...plan, rows: this.last?.plan.rows ?? [], proposals: this.last?.plan.proposals ?? [] } : plan;
        this.last = { plan: shown, doc, early };
        this.set({ plan: caughtUp(shown, doc), ...(early ? {} : { status: 'ready' as const }) });
        return this.settle(!early, this.now.plan);
      }
      case 'files':
        return this.answer(m.id, m.files);
      case 'inlay':
        return this.answer(m.id, m.problem);
      case 'cancelled':
        return clearTimeout(this.timer);
      case 'failed':
        return this.failed(m.text);
    }
  }

  private settle(all: boolean, plan: CamPlan | null) {
    const go = this.waiting.filter((w) => all || w.early);
    this.waiting = this.waiting.filter((w) => !all && !w.early);
    for (const w of go) w.go(plan);
  }

  private answer(id: number, r: unknown) {
    const go = this.answers.get(id) as ((r: unknown) => void) | undefined;
    this.answers.delete(id);
    go?.(r);
  }

  /**
   * The plan of the job wanted now, never one from before the last edit. Null
   * without stock, or when it is cancelled. `early`: the stock and the features
   * are enough; its toolpaths may be old ones.
   */
  current(early = false): Promise<CamPlan | null> {
    this.resume();
    const { last } = this;
    if (!this.job?.stock) return Promise.resolve(null);
    if (last && last.doc === this.job && (early || !last.early)) return Promise.resolve(this.now.plan);
    return new Promise((go) => this.waiting.push({ early, go }));
  }

  /** G-code files of the job wanted now, or why they can't be made. Null when cancelled. */
  async files(ask: FilesAsked): Promise<readonly GcodeFile[] | string | null> {
    if (!(await this.current())) return null;
    const { status } = this.now;
    this.set({ status: 'busy', at: 0, of: 0 });
    const r = await this.ask<readonly GcodeFile[] | string>((id) => ({ kind: 'files', id, ask }));
    // An edit made meanwhile is still being planned.
    if (this.last?.doc === this.job && this.now.status === 'busy') this.set({ status });
    return r;
  }

  /** What keeps an inlay of `doc` from being cut, or null; undefined when it was cancelled. */
  async inlay(doc: BilldDocument, inlay: string): Promise<string | null | undefined> {
    if (!(await this.current(true))) return undefined;
    this.answer(this.inlayAsked, undefined);
    return this.ask<string | null | undefined>((id) => ({ kind: 'inlay', id: (this.inlayAsked = id), patch: diff(this.there, doc), inlay }));
  }

  private ask<R>(m: (id: number) => ToPlanner): Promise<R | null> {
    return new Promise((go) => {
      const id = ++this.asked;
      this.answers.set(id, go as (r: never) => void);
      this.line!.send(m(id));
    });
  }
}

/** A toolpath with nothing worked out for it yet. */
function blank(t: Toolpath): PlannedRow {
  return { feature: null, toolpath: t, spec: t, tool: null, cut: null, moves: [], error: null, seconds: 0, through: false, depth: null, side: t.side ?? 'top' };
}

/** A plan from a moment ago with the job's toolpaths as they are now: new ones added, deleted ones gone, in their order. */
function caughtUp(plan: CamPlan, doc: BilldDocument): CamPlan {
  if (plan.rows.length === doc.toolpaths.length && plan.rows.every((r, i) => r.toolpath === doc.toolpaths[i])) return plan;
  const rows = new Map(plan.rows.map((r) => [r.toolpath!.id, r]));
  return {
    ...plan,
    rows: doc.toolpaths.map((t) => {
      const r = rows.get(t.id);
      if (!r) return blank(t);
      return r.toolpath === t ? r : { ...r, toolpath: t, spec: r.spec === r.toolpath ? t : { ...r.spec, name: t.name, key: t.key } };
    }),
    // Suggestions taken up meanwhile aren't suggested any more.
    proposals: plan.proposals.filter((p) => !doc.toolpaths.some((t) => t.key === p.spec.key)),
  };
}

/** The real worker. */
export const planningWorker: Connect = (hear, lost) => {
  const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  w.onmessage = (e: MessageEvent<FromPlanner>) => hear(e.data);
  w.onerror = (e) => lost(e.message || 'ran out of memory');
  return { send: (m) => w.postMessage(m), close: () => w.terminate() };
};
