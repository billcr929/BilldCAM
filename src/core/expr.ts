// Length equations typed into boxes: numbers (in the job's units unless they
// say mm, cm, in or "), + - * / and brackets, and named values such as
// Pocket1.depth or Stock.thickness. Names ignore spaces and capitals, so
// "Pocket 1" finds the step called "Pocket1" (and older files' "Pocket 1"). Used for toolpath depths now and
// meant for user variables later.

import { toMm, type Units } from './units';

/** Looks a name up ("pocket1.depth", already lower-case with no spaces); mm, or undefined if unknown. */
export type NameLookup = (name: string) => number | undefined;

/** How names are compared: no spaces, no capitals. */
export const plainName = (name: string) => name.replace(/\s+/g, '').toLowerCase();

/** A name equations can use as it stands. */
export const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

type Tok = { k: 'num'; v: number; bare: number | null } | { k: 'name'; v: string; text: string; from: number } | { k: 'op'; v: string };

const UNIT = '\\s*(mm|cm|inches|inch|in|")?';
// 1 1/2 or 1-1/2 (see parseNumber in units.ts), then plain numbers.
const MIXED = new RegExp(`^(\\d+)(\\s+|-)(\\d+)\\s*/\\s*(\\d+)(?![\\d.])${UNIT}`, 'i');
const NUMBER = new RegExp(`^(\\d+\\.?\\d*|\\.\\d+)${UNIT}`, 'i');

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
    const rest = s.slice(i);
    const number = (v: number, unit: string | undefined, length: number) => {
      const u = unit?.toLowerCase();
      out.push({ k: 'num', v: u === 'mm' ? v : u === 'cm' ? v * 10 : u ? toMm(v, 'in') : toMm(v, units), bare: u ? null : v });
      i += length;
    };
    // After a divide sign the number is the bottom of a fraction: 3/4-1/2 is a sum.
    const mixed = out[out.length - 1]?.v === '/' ? null : MIXED.exec(rest);
    if (mixed) {
      const [all, whole, joint, top, under, unit] = mixed;
      if (Number(under) > 0 && (joint !== '-' || Number(top) < Number(under))) {
        number(Number(whole) + Number(top) / Number(under), unit, all.length);
        continue;
      }
    }
    const num = NUMBER.exec(rest);
    if (num) {
      number(Number(num[1]), num[2], num[0].length);
      continue;
    }
    const name = /^[A-Za-z_][A-Za-z0-9_ ]*(\.[A-Za-z]+)?/.exec(rest);
    if (name) {
      const text = name[0].trimEnd();
      out.push({ k: 'name', v: plainName(text), text, from: i });
      i += name[0].length;
      continue;
    }
    return `Can’t read “${c}”`;
  }
  return out;
}

/** Every name an equation uses, as plainName gives them: pocket1.depth. */
export function namesIn(text: string): string[] {
  const toks = tokens(text, 'mm');
  return typeof toks === 'string' ? [] : toks.flatMap((t) => (t.k === 'name' ? [t.v] : []));
}

/** The step a name belongs to: pocket1 for pocket1.depth. */
export const ownerOf = (name: string) => name.split('.')[0]!;

/** The same equation after a step is renamed. */
export function renameIn(text: string, from: string, to: string): string {
  const toks = tokens(text, 'mm');
  if (typeof toks === 'string') return text;
  let out = text;
  for (const t of [...toks].reverse()) {
    if (t.k !== 'name' || ownerOf(t.v) !== plainName(from)) continue;
    const dot = t.text.indexOf('.');
    out = out.slice(0, t.from) + to.replace(/\s+/g, '') + (dot < 0 ? '' : t.text.slice(dot)) + out.slice(t.from + t.text.length);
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
