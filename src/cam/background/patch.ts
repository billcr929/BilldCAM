// Sends a new version of the document as what changed since the last one.
// An edit keeps every part it doesn't touch as the same object, so those are
// found without looking inside them. The other side puts them back as its own
// same objects, and everything remembered by object there (memo.ts) still counts.

export type Patch =
  /** The same as before. */
  | 0
  /** Something new, sent whole. */
  | { readonly v: unknown }
  /** A list or record with some of its items changed. `keys`: all of them in order, when they aren't the ones before. */
  | { readonly list: boolean; readonly keys?: readonly string[]; readonly set: readonly (readonly [string, Patch])[] };

type Rec = Record<string, unknown>;

/** Plain lists and records; anything else (number arrays, say) is sent whole. */
const plain = (v: unknown): v is Rec => typeof v === 'object' && v !== null && (Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype);

export function diff(old: unknown, now: unknown): Patch {
  if (Object.is(old, now)) return 0;
  if (!plain(old) || !plain(now) || Array.isArray(old) !== Array.isArray(now)) return { v: now };
  const keys = Object.keys(now);
  const before = Object.keys(old);
  const set: [string, Patch][] = [];
  for (const k of keys) {
    const p: Patch = Object.hasOwn(old, k) ? diff(old[k], now[k]) : { v: now[k] };
    if (p !== 0) set.push([k, p]);
  }
  const same = keys.length === before.length && keys.every((k, i) => k === before[i]);
  return { list: Array.isArray(now), ...(same ? {} : { keys }), set };
}

/** The new version, made from the old one without changing it. The keys keep their order: toolpaths are cut in it. */
export function patched(old: unknown, p: Patch): unknown {
  if (p === 0) return old;
  if ('v' in p) return p.v;
  const was = old as Rec;
  const set = new Map(p.set);
  const keys = p.keys ?? Object.keys(was);
  const at = (k: string) => {
    const change = set.get(k);
    return change === undefined ? was[k] : patched(was[k], change);
  };
  return p.list ? keys.map(at) : Object.fromEntries(keys.map((k) => [k, at(k)]));
}
