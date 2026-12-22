// Equations typed into number boxes: numbers (in the job's units unless they
// say mm, cm, in or "), + - * / and brackets, the user's variables (wall), and
// values the model holds (Pocket1.depth, Stock.thickness). Names ignore spaces
// and capitals, so "Pocket 1" finds the step called "Pocket1" (and older
// files' "Pocket 1").

import { parseLength, parseNumber, toMm, type Units } from './units';

/** A named value: a length in mm, or a plain number such as a count or a speed. */
export type Named = number | { readonly n: number };

/** Looks a name up ("pocket1.depth", already lower-case with no spaces); undefined if unknown. */
export type NameLookup = (name: string) => Named | undefined;

/**
 * What a box takes. A `length` is in mm. A `rate` is mm per minute, typed in
 * the job's units per minute. A `number` has no unit (rpm, %, degrees, counts).
 */
export type BoxKind = 'length' | 'rate' | 'number';

/** How names are compared: no spaces, no capitals. */
export const plainName = (name: string) => name.replace(/\s+/g, '').toLowerCase();

/** A name equations can use as it stands. */
export const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

interface At {
  readonly from: number;
  readonly to: number;
}
type Tok = At & ({ k: 'num'; v: number; unit: string | null } | { k: 'name'; v: string; text: string } | { k: 'op'; v: string } | { k: 'inch'; v: string });

const UNIT = '(?:\\s*(mm|cm|inches|inch|in|")(?![A-Za-z0-9_]))';
// 1 1/2 or 1-1/2 (see parseNumber in units.ts), 3/4" (the unit is on the whole fraction), then plain numbers.
const MIXED = new RegExp(`^(\\d+)(\\s+|-)(\\d+)\\s*/\\s*(\\d+)(?![\\d.])${UNIT}?`, 'i');
const FRACTION = new RegExp(`^()()(\\d+)\\s*/\\s*(\\d+)${UNIT}`, 'i');
const NUMBER = new RegExp(`^(\\d+\\.?\\d*|\\.\\d+)${UNIT}?`, 'i');

function tokens(s: string): Tok[] | string {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i]!;
    const rest = s.slice(i);
    const add = (length: number, t: { k: 'num'; v: number; unit: string | null } | { k: 'name'; v: string; text: string } | { k: 'op' | 'inch'; v: string }) => {
      out.push({ ...t, from: i, to: i + length } as Tok);
      i += length;
    };
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if ('+-*/()'.includes(c)) {
      add(1, { k: 'op', v: c });
      continue;
    }
    if (c === '"') {
      add(1, { k: 'inch', v: c });
      continue;
    }
    // After a divide sign the number is the bottom of a fraction: 3/4-1/2 is a sum.
    let mixed = out[out.length - 1]?.v === '/' ? null : MIXED.exec(rest);
    // A hyphen only joins a proper fraction: 3-4/2 is a sum too.
    if (mixed?.[2] === '-' && Number(mixed[3]) >= Number(mixed[4])) mixed = null;
    const frac = mixed ?? FRACTION.exec(rest);
    if (frac) {
      if (Number(frac[4]) === 0) return 'Divides by zero';
      add(frac[0].length, { k: 'num', v: Number(frac[1] || 0) + Number(frac[3]) / Number(frac[4]), unit: frac[5]?.toLowerCase() ?? null });
      continue;
    }
    const num = NUMBER.exec(rest);
    if (num) {
      add(num[0].length, { k: 'num', v: Number(num[1]), unit: num[2]?.toLowerCase() ?? null });
      continue;
    }
    const name = /^[A-Za-z_][A-Za-z0-9_ ]*(\.[A-Za-z]+)?/.exec(rest);
    if (name) {
      const text = name[0].trimEnd();
      add(text.length, { k: 'name', v: plainName(text), text });
      continue;
    }
    return `Can’t read “${c}”`;
  }
  return out;
}

const inUnit = (v: number, unit: string) => (unit === 'mm' ? v : unit === 'cm' ? v * 10 : toMm(v, 'in'));
const UNIT_WORDS = new Set(['mm', 'cm', 'in', 'inch', 'inches', '"']);

/**
 * A length, or a number that hasn't been given a unit. `pure` numbers came from
 * a variable with no unit or from dividing two lengths, so they never stand in for a
 * length by themselves: Stock.thickness / wall is "how many", not inches.
 */
type Val = At & ({ k: 'len'; mm: number } | { k: 'num'; v: number; pure: boolean });

interface Evaluated {
  readonly value: number;
  /** Where a bare number was read as a length in the job's units. */
  readonly bare: readonly At[];
}

function evaluate(text: string, kind: BoxKind, units: Units, lookup: NameLookup, zeroOk = false): Evaluated | string {
  const toks = tokens(text);
  if (typeof toks === 'string') return toks;
  if (toks.length === 0) return 'Nothing typed';
  let i = 0;
  const bare: At[] = [];
  const fail = (m: string): never => {
    throw new Error(m);
  };
  const isOp = (t: Tok | undefined, ops: string): boolean => t?.k === 'op' && ops.includes(t.v);
  /** Reads a value as a length: a number with no unit is in the job's units. */
  const length = (v: Val): number => {
    if (v.k === 'len') return v.mm;
    if (v.pure && kind !== 'rate') fail('That gives a plain number, not a length');
    bare.push({ from: v.from, to: v.to });
    return toMm(v.v, units);
  };
  const atom = (): Val => {
    const t = toks[i++];
    if (!t) return fail('The equation ends too soon');
    const at = { from: t.from, to: t.to };
    if (t.k === 'num') return t.unit ? { ...at, k: 'len', mm: inUnit(t.v, t.unit) } : { ...at, k: 'num', v: t.v, pure: false };
    if (t.k === 'name') {
      const v = lookup(t.v);
      if (v === undefined) return fail(`No value called ${t.text}`);
      return typeof v === 'number' ? { ...at, k: 'len', mm: v } : { ...at, k: 'num', v: v.n, pure: true };
    }
    if (isOp(t, '+-')) {
      const a = atom();
      const s = t.v === '-' ? -1 : 1;
      return a.k === 'len' ? { from: t.from, to: a.to, k: 'len', mm: s * a.mm } : { ...a, from: t.from, v: s * a.v };
    }
    if (isOp(t, '(')) {
      const v = sum();
      const end = toks[i++];
      if (!isOp(end, ')')) return fail('A bracket is not closed');
      const u = toks[i];
      // A unit after the bracket covers all of it: (1/2 + 1/8) in
      if (u && (u.k === 'inch' || (u.k === 'name' && UNIT_WORDS.has(u.v)))) {
        i++;
        if (v.k === 'len') return fail(`Unexpected “${u.v}”`);
        return { from: t.from, to: u.to, k: 'len', mm: inUnit(v.v, u.v) };
      }
      return { ...v, from: t.from, to: end!.to };
    }
    return fail(`Unexpected “${t.v}”`);
  };
  const product = (): Val => {
    let v = atom();
    while (isOp(toks[i], '*/')) {
      const times = toks[i++]!.v === '*';
      const r = atom();
      const at = { from: v.from, to: r.to };
      if (times) {
        if (v.k === 'len' && r.k === 'len') return fail('Can’t multiply two lengths');
        if (v.k === 'num' && r.k === 'num') v = { ...at, k: 'num', v: v.v * r.v, pure: v.pure && r.pure };
        else v = { ...at, k: 'len', mm: (v.k === 'len' ? v.mm : v.v) * (r.k === 'len' ? r.mm : r.v) };
        continue;
      }
      if ((r.k === 'len' ? r.mm : r.v) === 0 && !zeroOk) return fail('Divides by zero');
      if (r.k === 'num') v = v.k === 'len' ? { ...at, k: 'len', mm: v.mm / r.v } : { ...at, k: 'num', v: v.v / r.v, pure: v.pure && r.pure };
      else if (v.k === 'len') v = { ...at, k: 'num', v: v.mm / r.mm, pure: true };
      else return fail('Can’t divide a number by a length');
    }
    return v;
  };
  const sum = (): Val => {
    let v = product();
    while (isOp(toks[i], '+-')) {
      const s = toks[i++]!.v === '+' ? 1 : -1;
      const r = product();
      const at = { from: v.from, to: r.to };
      if (v.k === 'num' && r.k === 'num') v = { ...at, k: 'num', v: v.v + s * r.v, pure: v.pure || r.pure };
      else v = { ...at, k: 'len', mm: length(v) + s * length(r) };
    }
    return v;
  };
  try {
    const v = sum();
    if (i < toks.length) return `Unexpected “${text.slice(toks[i]!.from, toks[i]!.to)}”`;
    if (kind === 'number' && v.k === 'len') return 'That gives a length, not a plain number';
    const value = kind === 'number' ? (v as Val & { k: 'num' }).v : length(v);
    if (!Number.isFinite(value) && !zeroOk) return 'Not a number';
    return { value, bare };
  } catch (e) {
    return (e as Error).message;
  }
}

/** Works out a length equation, in mm, or says why it can't. */
export function evalLength(text: string, units: Units, lookup: NameLookup): number | string {
  return evalBox(text, 'length', units, lookup);
}

/** Works out an equation for a box of any kind, or says why it can't. */
export function evalBox(text: string, kind: BoxKind, units: Units, lookup: NameLookup): number | string {
  const r = evaluate(text, kind, units, lookup);
  return typeof r === 'string' ? r : r.value;
}

/** What was typed in a box. `expr` is set when it uses a name, so it has to be worked out again later. */
export interface BoxValue {
  readonly value: number;
  readonly expr?: string;
}

/** Reads anything a number box takes: 0.5, 3/4, 1-1/2, 12mm, wall * 2, =wall * 2. */
export function readBox(typed: string, kind: BoxKind, units: Units, lookup: NameLookup): BoxValue | string {
  const text = typed.trim().replace(/^=\s*/, '');
  const plain = kind === 'length' ? parseLength(text, units) : parseNumber(text);
  if (plain !== null) return { value: kind === 'rate' ? toMm(plain, units) : plain };
  const value = evalBox(text, kind, units, lookup);
  if (typeof value === 'string') return value;
  return namesIn(text).length > 0 ? { value, expr: text } : { value };
}

/** Every name an equation uses, as plainName gives them: wall, pocket1.depth. */
export function namesIn(text: string): string[] {
  const toks = tokens(text);
  if (typeof toks === 'string') return [];
  return toks.flatMap((t, i) => {
    const before = toks[i - 1];
    // The unit in "(1 + 2) in" is not a name.
    const unit = t.k === 'name' && UNIT_WORDS.has(t.v) && before?.k === 'op' && before.v === ')';
    return t.k === 'name' && !unit ? [t.v] : [];
  });
}

/** The variable or step a name belongs to: pocket1 for pocket1.depth. */
export const ownerOf = (name: string) => name.split('.')[0]!;

/** The same equation after a variable or step is renamed. */
export function renameIn(text: string, from: string, to: string): string {
  const toks = tokens(text);
  if (typeof toks === 'string') return text;
  let out = text;
  for (const t of [...toks].reverse()) {
    if (t.k !== 'name' || ownerOf(t.v) !== plainName(from)) continue;
    const dot = t.text.indexOf('.');
    out = out.slice(0, t.from) + to.replace(/\s+/g, '') + (dot < 0 ? '' : t.text.slice(dot)) + out.slice(t.to);
  }
  return out;
}

/**
 * The same equation with its units written out, so it still means the same
 * after the job's units change: wall + 0.25 becomes wall + 0.25in.
 */
export function withUnits(text: string, kind: BoxKind, units: Units, lookup: NameLookup): string {
  // Only the shape of the equation matters here, so a value that is gone counts as a length.
  const r = evaluate(text, kind, units, (n) => lookup(n) ?? 1, true);
  if (typeof r === 'string') return text;
  let out = text;
  for (const { from, to } of [...r.bare].sort((a, b) => b.from - a.from)) {
    const part = out.slice(from, to);
    const simple = /^(\d+\.?\d*|\.\d+|\([^()]*\))$/.test(part);
    out = out.slice(0, from) + (simple ? part : `(${part})`) + units + out.slice(to);
  }
  return out;
}
