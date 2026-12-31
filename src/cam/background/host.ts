// The planning worker's side: keeps the job as the app last sent it, works out
// its toolpaths, and answers questions about it. It looks for messages between
// toolpaths, so a newer edit takes over from the one being planned, and Cancel
// is heard. What was worked out by then is remembered, so little is done twice.

import { deepFreeze } from '../../core/store';
import type { BilldDocument } from '../../core/model';
import { boardSteps, exportGcode, sheetSteps } from '../export';
import { inlaySteps, planSteps, type CamPlan, type PlanStep } from '../plan';
import type { Carver } from '../relief/plan';
import type { GcodeFile } from '../post';
import { PlanPacker, type FromPlanner, type ToPlanner } from './messages';
import { patched } from './patch';

/** Works out 3D toolpaths, in another worker (see BackgroundCarver). */
export interface HostCarver {
  readonly carver: Carver;
  readonly atOnce: Carver;
  halt(): void;
}

type Say = (m: FromPlanner, hand?: Transferable[]) => void;
type Ask<K extends ToPlanner['kind']> = Extract<ToPlanner, { kind: K }>;

/** How long to work before looking for messages, ms. */
const LOOK = 25;

/** Lets waiting messages in. */
const breathe = () => new Promise<void>((go) => setTimeout(go, 0));

const STOPPED = Symbol('stopped');

export class PlanHost {
  private doc: BilldDocument | null = null;
  private seq = 0;
  /** The job in `doc` still has to be planned. */
  private wanted = false;
  private plan: CamPlan | null = null;
  /** Each with the job as it was when Save was picked. */
  private files: { readonly ask: Ask<'files'>; readonly doc: BilldDocument; readonly plan: CamPlan | null }[] = [];
  /** Only the last one matters. */
  private inlay: { readonly ask: Ask<'inlay'>; readonly doc: BilldDocument } | null = null;
  private cancelled = false;
  private busy = false;
  private readonly packer = new PlanPacker();
  private readonly carve: HostCarver;

  constructor(
    private readonly say: Say,
    carver: (onResult: () => void, onProgress: (done: number) => void) => HostCarver,
  ) {
    // A 3D toolpath came back: the plan can take it in.
    this.carve = carver(
      () => {
        if (this.cancelled) return;
        this.wanted = true;
        void this.work();
      },
      (done) => say({ kind: 'carving', done }),
    );
  }

  hear(m: ToPlanner) {
    if (m.kind === 'cancel') {
      this.cancelled = true;
      this.wanted = false;
      this.files = [];
      this.inlay = null;
      this.carve.halt();
      // While something is under way, it says so itself once it has stopped.
      if (!this.busy) this.say({ kind: 'cancelled' });
      return;
    }
    this.cancelled = false;
    if (m.kind === 'job') {
      this.doc = deepFreeze(patched(this.doc, m.patch) as BilldDocument);
      this.seq = m.seq;
      this.wanted = true;
      this.plan = null;
    } else if (m.kind === 'files') this.files.push({ ask: m, doc: this.doc!, plan: this.plan });
    else this.inlay = { ask: m, doc: deepFreeze(patched(this.doc, m.patch) as BilldDocument) };
    void this.work();
  }

  private async work() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (;;) {
        await breathe();
        if (this.cancelled) {
          this.say({ kind: 'cancelled' });
          break;
        }
        if (this.wanted) await this.planJob();
        else if (this.files.length) await this.makeFiles(this.files.shift()!);
        else if (this.inlay) await this.checkInlay();
        else break;
      }
    } catch (e) {
      this.say({ kind: 'failed', text: e instanceof Error ? e.message : String(e) });
    }
    this.busy = false;
  }

  /** Go through the steps, stopping for messages. `stale`: nobody wants the answer any more. */
  private async through<R>(steps: Generator<PlanStep, R>, stale: () => boolean, each?: (s: PlanStep) => void): Promise<R | typeof STOPPED> {
    let last = performance.now();
    for (;;) {
      const s = steps.next();
      if (s.done) return s.value;
      each?.(s.value);
      if (performance.now() - last < LOOK) continue;
      await breathe();
      if (this.cancelled || stale()) return STOPPED;
      last = performance.now();
    }
  }

  private async planJob() {
    const { doc, seq } = this;
    this.wanted = false;
    const plan = await this.through(planSteps(doc!, this.carve.carver), () => seq !== this.seq, (s) => {
      if (s.survey) {
        const p = this.packer.pack(s.survey, true);
        this.say({ kind: 'survey', seq, plan: p.plan }, p.hand);
      }
      this.say({ kind: 'at', seq, at: s.at, of: s.of });
    });
    if (plan === STOPPED) return;
    this.plan = plan;
    const p = this.packer.pack(plan);
    this.say({ kind: 'plan', seq, plan: p.plan }, p.hand);
  }

  private async makeFiles({ ask: { id, ask }, doc: whole, plan: wholePlan }: PlanHost['files'][number]) {
    const { seq } = this;
    const { carver, atOnce } = this.carve;
    const { every, programName, mode, machine, only } = ask;
    // Bill (12-30): selected toolpaths only. Each plans the same alone (they are independent), so the others are simply left out.
    const doc = only ? onlyThese(whole, only) : whole;
    const plan = only ? undefined : wholePlan;
    // Other boards' toolpaths can't be picked here, so only the open board.
    const all = only ? null : every;
    const steps = function* (): Generator<PlanStep, readonly GcodeFile[] | string> {
      if (all !== null && doc.boards) return yield* boardSteps(doc, all, mode, machine, atOnce);
      if (doc.sheets && doc.sheets.count > 1) return yield* sheetSteps(doc, programName, mode, machine, atOnce);
      return exportGcode(doc, plan ?? (yield* planSteps(doc, carver)), programName, mode, machine);
    };
    // Edits made meanwhile wait.
    const files = await this.through(steps(), () => false, (s) => this.say({ kind: 'at', seq, at: s.at, of: s.of }));
    if (files !== STOPPED) this.say({ kind: 'files', id, files });
  }

  private async checkInlay() {
    const now = this.inlay!;
    const problem = await this.through(inlaySteps(now.doc, now.ask.inlay), () => this.inlay !== now || this.wanted);
    if (problem === STOPPED) return;
    if (this.inlay === now) this.inlay = null;
    this.say({ kind: 'inlay', id: now.ask.id, problem });
  }
}

/** The job with every toolpath but these unticked. */
export const onlyThese = (doc: BilldDocument, ids: readonly string[]): BilldDocument => ({ ...doc, toolpaths: doc.toolpaths.map((t) => (t.enabled && !ids.includes(t.id) ? { ...t, enabled: false } : t)) });
