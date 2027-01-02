// Keeps a copy of unsaved work while the user draws. The copy lives in
// BilldCAM's own folder; the user's .billd file is only ever written by Save.

import { serializeRecovery } from '../core/recovery';
import type { DocumentStore } from '../core/store';
import type { BilldDocument } from '../core/model';

/** Where copies are kept. */
export interface AutosaveBackend {
  write(text: string): Promise<void>;
  clear(): Promise<void>;
  /** Copies whose BilldCAM is no longer running, newest first. */
  left(): Promise<LeftCopy[]>;
  discard(id: string): Promise<void>;
}

export interface LeftCopy {
  readonly id: string;
  /** When it was written, in ms since 1970. */
  readonly modified: number;
  readonly text: string;
}

/** Write once the user has paused this long... */
const PAUSE_MS = 1000;
/** ...and at least this often while they don't pause. */
const MAX_WAIT_MS = 5000;

export class Autosaver {
  /** Where the job was last saved (or, once recovered, where Save will suggest). */
  jobPath: string | null = null;
  onError: (message: string) => void = () => {};
  /** Off: no copy is kept. */
  enabled = true;

  private timer: ReturnType<typeof setTimeout> | null = null;
  private waitingSince = 0;
  /** What the copy on disk holds: a document, null for no copy, undefined when a write failed. */
  private onDisk: BilldDocument | null | undefined = null;
  private queue: Promise<unknown> = Promise.resolve();
  private failed = false;

  constructor(
    private readonly store: DocumentStore,
    private readonly backend: AutosaveBackend,
  ) {
    store.subscribe(this.schedule);
  }

  enable = (on: boolean): void => {
    if (on === this.enabled) return;
    this.enabled = on;
    this.schedule();
  };

  left = (): Promise<LeftCopy[]> => this.backend.left();
  discard = (id: string): Promise<void> => this.backend.discard(id);

  /** Bring the copy up to date now. Resolves to whether it is. */
  flush = (): Promise<boolean> => {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    // One at a time, so an older write can never land after a newer one.
    const run = this.queue.then(this.sync);
    this.queue = run;
    return run;
  };

  private schedule = (): void => {
    const now = Date.now();
    if (this.timer) clearTimeout(this.timer);
    else this.waitingSince = now;
    const wait = Math.max(0, Math.min(PAUSE_MS, this.waitingSince + MAX_WAIT_MS - now));
    this.timer = setTimeout(() => void this.flush(), wait);
  };

  private sync = async (): Promise<boolean> => {
    // A saved job needs no copy.
    const want = this.enabled && this.store.isDirty() ? this.store.getDocument() : null;
    if (want === this.onDisk) return true;
    try {
      if (want) await this.backend.write(serializeRecovery(want, this.jobPath));
      else await this.backend.clear();
      this.onDisk = want;
      this.failed = false;
      return true;
    } catch (e) {
      this.onDisk = undefined;
      // Say it once, not after every edit.
      if (!this.failed) this.onError(`Autosave failed: ${e instanceof Error ? e.message : String(e)}`);
      this.failed = true;
      return false;
    }
  };
}
