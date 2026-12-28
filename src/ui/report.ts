// The way in to a bug report, and what it knows about the app around it. Kept
// apart from App.tsx so a report can still be made after App has crashed.

import { errorText } from '../core/bugReport';

export interface ReportContext {
  /** The job's file name. */
  readonly job: string;
  readonly build: string;
  readonly view: string;
  readonly sections: readonly string[];
}

let context: ReportContext | null = null;
export const setReportContext = (c: ReportContext) => {
  context = c;
};
export const reportContext = () => context;

const KEPT = 10;
const errors: string[] = [];
/** Keep an error for the next report. Nothing is written or sent. */
export function noteError(e: unknown): void {
  errors.push(`${new Date().toLocaleTimeString()} ${errorText(e)}`);
  if (errors.length > KEPT) errors.shift();
}
export const notedErrors = (): readonly string[] => [...errors];

window.addEventListener('error', (e) => noteError(e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => noteError(e.reason));

const OPEN = 'billdcam-report';
export const openReport = () => void window.dispatchEvent(new Event(OPEN));
export function onOpenReport(open: () => void): () => void {
  window.addEventListener(OPEN, open);
  return () => window.removeEventListener(OPEN, open);
}
