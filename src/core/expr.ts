// Length equations typed into boxes: numbers (in the job's units unless they
// say mm, cm, in or "), + - * / and brackets, and named values such as
// Pocket1.depth or Stock.thickness. Names ignore spaces and capitals, so
// "Pocket 1" finds the step called "Pocket1" (and older files' "Pocket 1"). Used for toolpath depths now and
// meant for user variables later.

import { toMm, type Units } from './units';

/** Looks a name up ("pocket1.depth", already lower-case with no spaces); mm, or undefined if unknown. */
export type NameLookup = (name: string) => number | undefined;

type Tok = { k: 'num'; v: number; bare: number | null } | { k: 'name'; v: string } | { k: 'op'; v: string };

function tokens(text: string, units: Units): Tok[] | string {
  const out: Tok[] = [];
  let i = 0;
  const s = text;
  while (i < s.length) {
    const c = s[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if ('+-*/()'.includes(c)) {
      out.push({ k: 'op', v: c });
      i++;
      continue;
    }
    const num = /^(\d+\.?\d*|\.\d+)\s*(mm|cm|inches|inch|in|")?/i.exec(s.slice(i));
    if (num) {
      const v = Number(num[1]);
      const u = num[2]?.toLowerCase();
      out.push({ k: 'num', v: u === 'mm' ? v : u === 'cm' ? v * 10 : u ? toMm(v, 'in') : toMm(v, units), bare: u ? null : v });
      i += num[0].length;
      continue;
    }
    const name = /^[A-Za-z_][A-Za-z0-9_ ]*(\.[A-Za-z]+)?/.exec(s.slice(i));
    if (name) {
      out.push({ k: 'name', v: name[0].replace(/\s+/g, '').toLowerCase() });
      i += name[0].length;
      continue;
    }
    return `Can’t read “${c}”`;
  }
  return out;
}

/** Works out a length equation, in mm, or says why it can't. */
export function evalLength(text: string, units: Units, lookup: NameLookup): number | string {
  const toks = tokens(text, units);
  if (typeof toks === 'string') return toks;
  if (toks.length === 0) return 'Nothing typed';
  let i = 0;
  const peek = () => toks[i];
  const fail = (m: string): never => {
    throw new Error(m);
  };
  // A value is a length in mm; `bare` is set for a plain number with no unit,
  // so "2 * Pocket1.depth" doubles the depth instead of multiplying by 2".
  type Val = { mm: number; bare: number | null };
  const len = (mm: number): Val => ({ mm, bare: null });
  const atom = (): Val => {
    const t = toks[i++];
    if (!t) return fail('The equation ends too soon');
    if (t.k === 'num') return { mm: t.v, bare: t.bare };
    if (t.k === 'name') {
      const v = lookup(t.v);
      return v === undefined ? fail(`No value called ${t.v}`) : len(v);
    }
    if (t.v === '-' || t.v === '+') {
      const a = atom();
      const s = t.v === '-' ? -1 : 1;
      return { mm: s * a.mm, bare: a.bare === null ? null : s * a.bare };
    }
    if (t.v === '(') {
      const v = sum();
      if (toks[i]?.v !== ')') fail('A bracket is not closed');
      i++;
      return v;
    }
    return fail(`Unexpected “${t.v}”`);
  };
  const product = (): Val => {
    let v = atom();
    for (let t = peek(); t && t.k === 'op' && (t.v === '*' || t.v === '/'); t = peek()) {
      i++;
      const r = atom();
      if (t.v === '*') {
        if (v.bare !== null && r.bare !== null) v = { mm: toMm(v.bare * r.bare, units), bare: v.bare * r.bare };
        else if (v.bare !== null) v = len(v.bare * r.mm);
        else if (r.bare !== null) v = len(v.mm * r.bare);
        else fail('Can’t multiply two lengths');
      } else {
        if ((r.bare ?? r.mm) === 0) fail('Divides by zero');
        if (r.bare !== null) v = v.bare !== null ? { mm: toMm(v.bare / r.bare, units), bare: v.bare / r.bare } : len(v.mm / r.bare);
        else fail('Can’t divide by a length');
      }
    }
    return v;
  };
  const sum = (): Val => {
    let v = product();
    for (let t = peek(); t && t.k === 'op' && (t.v === '+' || t.v === '-'); t = peek()) {
      i++;
      const r = product();
      v = len(t.v === '+' ? v.mm + r.mm : v.mm - r.mm);
    }
    return v;
  };
  try {
    const v = sum().mm;
    if (i < toks.length) return `Unexpected “${toks[i]!.v}”`;
    return Number.isFinite(v) ? v : 'Not a number';
  } catch (e) {
    return (e as Error).message;
  }
}
