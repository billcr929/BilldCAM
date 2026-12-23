// Holds the current document, runs commands through applyCommand, and keeps
// undo/redo history. Views subscribe to it and redraw when it changes.

import { applyCommand, isUndoable, type Command } from './commands';
import { createDocument, type BilldDocument } from './model';

export type Listener = (doc: BilldDocument) => void;

const HISTORY_LIMIT = 200;

/** Freeze the whole tree so any view that tries to edit the model directly fails loudly. */
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
  }
  return value;
}

export class DocumentStore {
  private doc: BilldDocument;
  private past: BilldDocument[] = [];
  private future: BilldDocument[] = [];
  private listeners = new Set<Listener>();
  private changeCount = 0;
  private savedAt = 0;
  /** Counts the jobs opened, so views can tell another job from an edit. */
  opened = 0;

  constructor(doc: BilldDocument = createDocument()) {
    this.doc = deepFreeze(doc);
  }

  getDocument = (): BilldDocument => this.doc;

  /** Run a command. Returns an error message if the command was refused. */
  dispatch = (cmd: Command): string | null => {
    let result: ReturnType<typeof applyCommand>;
    try {
      result = applyCommand(this.doc, cmd);
    } catch (e) {
      // A fault in here leaves the job as it was; say so instead of doing nothing.
      console.error(e);
      return `That didn’t work: ${e instanceof Error ? e.message : String(e)}`;
    }
    if (!result.ok) return result.error;
    if (result.doc === this.doc) return null;
    if (isUndoable(cmd)) {
      this.past.push(this.doc);
      if (this.past.length > HISTORY_LIMIT) this.past.shift();
      this.future = [];
    }
    this.set(result.doc);
    return null;
  };

  canUndo = (): boolean => this.past.length > 0;
  canRedo = (): boolean => this.future.length > 0;

  undo = (): void => {
    const prev = this.past.pop();
    if (!prev) return;
    this.future.push(this.doc);
    this.set(this.keepViewOnly(prev));
  };

  redo = (): void => {
    const next = this.future.pop();
    if (!next) return;
    this.past.push(this.doc);
    this.set(this.keepViewOnly(next));
  };

  /** Start over with a different document (New or Open). Clears history. `unsaved`: it isn't in a file yet (recovered work). */
  replace = (doc: BilldDocument, unsaved = false): void => {
    this.past = [];
    this.future = [];
    this.opened++;
    // Set before listeners run, so they see the right isDirty().
    this.savedAt = unsaved ? -1 : this.changeCount + 1;
    this.set(doc);
  };

  /** `doc` is now in a file. If the job was edited while it was being written, it still counts as unsaved. */
  markSaved = (doc: BilldDocument = this.doc): void => {
    if (doc !== this.doc) return;
    this.savedAt = this.changeCount;
    for (const l of this.listeners) l(this.doc);
  };

  isDirty = (): boolean => this.changeCount !== this.savedAt;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(doc: BilldDocument): void {
    this.doc = deepFreeze(doc);
    this.changeCount++;
    for (const l of this.listeners) l(this.doc);
  }

  /**
   * Undo restores modelling changes, but keeps the current show/hide state
   * and active layer where those layers still exist.
   */
  private keepViewOnly(target: BilldDocument): BilldDocument {
    const current = new Map(this.doc.layers.map((l) => [l.id, l]));
    const layers = target.layers.map((l) => {
      const now = current.get(l.id);
      return now && now.visible !== l.visible ? { ...l, visible: now.visible } : l;
    });
    const activeLayerId = layers.some((l) => l.id === this.doc.activeLayerId)
      ? this.doc.activeLayerId
      : target.activeLayerId;
    return { ...target, layers, activeLayerId };
  }
}
