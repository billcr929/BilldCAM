// The autosave copy of a job: the job itself plus where it was last saved, so
// it can be offered back by name. The job inside is the same text as a .billd file.

import type { BilldDocument } from './model';
import { BilldFileError, FILE_EXTENSION, parseDocument, serializeDocument } from './file';
import { unreadSettings } from './unread';

const FORMAT = 'billdcam-autosave';
const RECOVERED = ' (recovered)';

export function serializeRecovery(doc: BilldDocument, jobPath: string | null): string {
  return JSON.stringify({ format: FORMAT, version: 1, jobPath, job: serializeDocument(doc) });
}

function read(text: string): { jobPath: string | null; job: string } | null {
  try {
    const raw = JSON.parse(text) as Record<string, unknown> | null;
    if (raw?.format !== FORMAT || typeof raw.job !== 'string') return null;
    return { jobPath: typeof raw.jobPath === 'string' ? raw.jobPath : null, job: raw.job };
  } catch {
    return null;
  }
}

/** Where the job was last saved: null if it never was, undefined if the copy can't be read. */
export function recoveryPath(text: string): string | null | undefined {
  const r = read(text);
  return r ? r.jobPath : undefined;
}

/** The job in an autosave copy. Throws BilldFileError with a plain message if it can't be read. */
export function parseRecovery(text: string): BilldDocument {
  const r = read(text);
  if (!r) throw new BilldFileError('The autosave copy is damaged');
  return parseDocument(r.job);
}

/** The settings in an autosave copy that `doc`, read from it, doesn't have (see unreadSettings). */
export function unreadInRecovery(text: string, doc: BilldDocument): string[] {
  const r = read(text);
  return r ? unreadSettings(r.job, doc) : [];
}

/** Where to suggest saving a recovered job: next to the original, under a different name. */
export function recoveredPath(jobPath: string | null): string {
  const base = (jobPath ?? 'Untitled').replace(new RegExp(`\\.${FILE_EXTENSION}$`, 'i'), '');
  return `${base.endsWith(RECOVERED) ? base : base + RECOVERED}.${FILE_EXTENSION}`;
}
