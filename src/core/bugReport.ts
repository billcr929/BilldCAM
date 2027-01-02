// What goes in a bug report. Nothing here sends anything.

export const ISSUES_URL = 'https://github.com/billcr929/BilldCAM/issues/new';
/** GitHub refuses longer addresses. */
const MAX_URL = 7000;

/** What a message can be about, in the order offered. `support` ones lead to the support page instead of a message. */
export const ABOUT = [
  { id: 'bug', label: 'Bug', ask: 'What went wrong' },
  { id: 'problem', label: 'Problem or question', ask: 'What you need help with' },
  { id: 'request', label: 'Feature request', ask: 'What you would like' },
  { id: 'money', label: 'I want to give you money', support: true },
  { id: 'support', label: 'How can I support this?', support: true },
] as const;
export type About = (typeof ABOUT)[number]['id'];

export interface ReportFacts {
  /** The label of what it is about. */
  readonly about: string;
  readonly what: string;
  readonly version: string;
  /** Label and value, in the order shown. */
  readonly facts: readonly (readonly [string, string])[];
  /** What went wrong inside the app since it started. */
  readonly errors: readonly string[];
}

/** Windows and Mac folder paths name the user. */
export const withoutUserName = (text: string) => text.replace(/([\\/](?:Users|home)[\\/]+)[^\\/\n]+/gi, '$1…');

/** report.txt */
export function reportText(r: ReportFacts): string {
  const lines = [r.what.trim() || '(nothing written)', '', `About: ${r.about}`, `BilldCAM: ${r.version}`, ...r.facts.map(([k, v]) => `${k}: ${v}`)];
  if (r.errors.length > 0) lines.push('', 'Errors:', ...r.errors);
  return withoutUserName(lines.join('\n')) + '\n';
}

/** GitHub's new issue page with the text filled in. The user still attaches the file and submits it. */
export function issueUrl(r: ReportFacts, file: string): string {
  // Half a letter, which encodeURIComponent refuses.
  const what = r.what.trim().replace(/\p{Surrogate}/gu, '\uFFFD');
  const first = [...`${r.about}: ${what.split('\n')[0]}`];
  const title = first.length > 80 ? first.slice(0, 79).join('') + '…' : first.join('');
  const build = (letters: readonly string[], cut: boolean) => {
    const text = letters.join('') + (cut ? '… (the rest is in the report file)' : '');
    const body = `${text}\n\n**Drop the report file here:** ${file}\n\n\n---\n${r.about} · BilldCAM ${r.version}`;
    return `${ISSUES_URL}?title=${encodeURIComponent(withoutUserName(title))}&body=${encodeURIComponent(withoutUserName(body))}`;
  };
  let letters = [...what];
  let url = build(letters, false);
  while (url.length > MAX_URL) {
    letters = letters.slice(0, Math.floor(letters.length * 0.8));
    url = build(letters, true);
  }
  return url;
}

/** Turns what was thrown into text. */
export function errorText(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  return e.stack?.includes(e.message) ? e.stack : `${e.name}: ${e.message}`;
}
