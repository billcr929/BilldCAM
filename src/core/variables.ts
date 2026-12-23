// The user's named values, such as wall = 0.375, for use in any number box.
// A variable is a length or a plain number (unit: none), and can be worked out
// from other variables. What uses them is in formulas.ts.

import type { BilldDocument, Variable } from './model';
import { NAME, evalBox, namesIn, plainName, readBox, type NameLookup } from './expr';

export type VariableCommand =
  /** `text` is what was typed: 0.375, 3/8, wall * 2. Without a kind, a length unless it can only be a number. */
  | { readonly type: 'addVariable'; readonly name: string; readonly text: string; readonly kind?: Variable['kind'] }
  | { readonly type: 'updateVariable'; readonly id: string; readonly name?: string; readonly text?: string; readonly kind?: Variable['kind'] }
  | { readonly type: 'deleteVariable'; readonly id: string };

type Result = { ok: true; doc: BilldDocument } | { ok: false; error: string };

const TAKEN = new Set(['stock', 'in', 'inch', 'inches', 'mm', 'cm']);
/** Names BilldCAM gives to steps, so a later step can't clash with a variable. */
const STEP_NAME = /^(extrude|pocket|cutout|carve)\d+$/;

export function variableNamed(doc: BilldDocument, name: string): Variable | undefined {
  const n = plainName(name);
  return doc.variables.find((v) => plainName(v.name) === n);
}

/** Why a variable can't have this name, or null. */
export function checkName(doc: BilldDocument, name: string, self?: string): string | null {
  if (!name) return 'Name is empty';
  if (/\s/.test(name)) return 'No spaces in names';
  if (/^\d/.test(name)) return 'Names start with a letter';
  if (!NAME.test(name)) return 'Use only letters, numbers and _ in names';
  const n = plainName(name);
  if (TAKEN.has(n) || STEP_NAME.test(n)) return `${name} is kept for BilldCAM`;
  const clash = variableNamed(doc, name);
  if (clash && clash.id !== self) return `${clash.name} already exists`;
  if (doc.steps.some((s) => plainName(s.name) === n)) return `${name} is already a feature`;
  return null;
}

/** What each variable is worth, for equations. */
export function variableLookup(variables: readonly Variable[]): NameLookup {
  const map = new Map(variables.map((v) => [plainName(v.name), v.kind === 'length' ? v.value : { n: v.value }]));
  return (name) => map.get(name);
}

/** Works out variables that come from other variables, whatever their order, or says what is wrong. */
export function settleVariables(doc: BilldDocument): readonly Variable[] | string {
  if (!doc.variables.some((v) => v.expr !== undefined)) return doc.variables;
  const byName = new Map(doc.variables.map((v) => [plainName(v.name), v]));
  const done = new Map<string, Variable>();
  const busy = new Set<string>();
  const settle = (v: Variable): Variable => {
    const had = done.get(v.id);
    if (had) return had;
    if (busy.has(v.id)) throw new Error(`${v.name} can’t use itself`);
    busy.add(v.id);
    let out = v;
    if (v.expr !== undefined) {
      const used = namesIn(v.expr).flatMap((n) => byName.get(n) ?? []).map(settle);
      const value = evalBox(v.expr, v.kind, doc.units, variableLookup(used));
      if (typeof value === 'string') throw new Error(`${v.name}: ${value}`);
      if (value !== v.value) out = { ...v, value };
    }
    done.set(v.id, out);
    return out;
  };
  try {
    return doc.variables.map(settle);
  } catch (e) {
    return (e as Error).message;
  }
}

export function applyVariableCommand(doc: BilldDocument, cmd: VariableCommand): Result {
  const fail = (error: string): Result => ({ ok: false, error });
  const lookup = variableLookup(doc.variables);

  if (cmd.type === 'addVariable') {
    const name = cmd.name.trim();
    const err = checkName(doc, name);
    if (err) return fail(err);
    let kind = cmd.kind ?? 'length';
    let read = readBox(cmd.text, kind, doc.units, lookup);
    if (typeof read === 'string' && !cmd.kind) {
      const asNumber = readBox(cmd.text, 'number', doc.units, lookup);
      if (typeof asNumber !== 'string') [kind, read] = ['number', asNumber];
    }
    if (typeof read === 'string') return fail(`${name}: ${read}`);
    return { ok: true, doc: { ...doc, variables: [...doc.variables, { id: `V${doc.nextId}`, name, kind, ...read }], nextId: doc.nextId + 1 } };
  }

  const v = doc.variables.find((x) => x.id === cmd.id);
  if (!v) return fail('That variable is gone');
  // Whether anything still uses it is checked for every command, in commands.ts.
  if (cmd.type === 'deleteVariable') return { ok: true, doc: { ...doc, variables: doc.variables.filter((x) => x !== v) } };

  const name = cmd.name?.trim() ?? v.name;
  const err = checkName(doc, name, v.id);
  if (err) return fail(err);
  const kind = cmd.kind ?? v.kind;
  let next: Variable = { ...v, name, kind };
  if (cmd.text !== undefined) {
    const read = readBox(cmd.text, kind, doc.units, lookup);
    if (typeof read === 'string') return fail(`${name}: ${read}`);
    next = { id: v.id, name, kind, ...read };
  } else if (kind !== v.kind && v.expr === undefined) {
    // 0.375" becomes 0.375, and back.
    const perUnit = doc.units === 'in' ? 25.4 : 1;
    next = { ...next, value: kind === 'number' ? v.value / perUnit : v.value * perUnit };
  }
  return { ok: true, doc: { ...doc, variables: doc.variables.map((x) => (x === v ? next : x)) } };
}
