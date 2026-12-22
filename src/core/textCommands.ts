// Editable text: adding it, changing its wording or look, and keeping it in
// step with its curves.
//
// Fonts are read outside the core (see src/text), so a command brings the
// finished outlines with it. Replacing the outlines gives every curve a new
// id, so whatever was built on the old letters is pointed at the new ones.

import { apply, type Affine } from './editCommands';
import { curvePointIds, type BilldDocument, type Profile, type TextItem, type TextSpec } from './model';
import { encloses, findLoops, type Loop } from './regions';
import { addCurves, deleteCurves, type AddCurves } from './sketchCommands';

export type TextCommand =
  /** Add text, or with `id` replace that text's wording, look and outlines. Outlines come letter by letter. */
  | { readonly type: 'setText'; readonly id?: string; readonly spec: TextSpec; readonly points: AddCurves['points']; readonly curves: AddCurves['curves'] }
  /** Keep the letters as plain shapes that can be edited one by one. */
  | { readonly type: 'textToShapes'; readonly ids: readonly string[] };

type Result = { ok: true; doc: BilldDocument } | { ok: false; error: string };

/** What's wrong with some text, or null. */
export function checkText(s: TextSpec): string | null {
  if (!s.text.trim()) return 'No text';
  if (![s.height, s.letterSpacing, s.lineSpacing, s.angle, s.at.x, s.at.y, s.anchor.fx, s.anchor.fy].every(Number.isFinite)) return 'Not a number';
  if (s.height <= 0) return 'Text height must be more than zero';
  if (s.lineSpacing <= 0) return 'Line spacing must be more than zero';
  return null;
}

/** The text a curve belongs to. */
export function textOf(doc: BilldDocument, curveId: string): TextItem | undefined {
  return doc.texts.find((t) => t.curves.includes(curveId));
}

/** These curves, with every text they touch taken whole. */
export function wholeTexts(doc: BilldDocument, curveIds: Iterable<string>): string[] {
  const ids = new Set(curveIds);
  for (const t of doc.texts) if (t.curves.some((id) => ids.has(id))) for (const id of t.curves) ids.add(id);
  return [...ids];
}

/** The closed outlines of some text, letter by letter. */
export function loopsInText(loops: readonly Loop[], text: Pick<TextItem, 'curves'>): Loop[] {
  const order = new Map(text.curves.map((id, i) => [id, i]));
  const first = (l: Loop) => Math.min(...l.curveIds.map((id) => order.get(id)!));
  return loops.filter((l) => l.curveIds.every((id) => order.has(id))).sort((a, b) => first(a) - first(b));
}

/** What to build on for each letter: its outline minus the holes in it, so an O stays open. */
export function letterAreas(own: readonly Loop[]): Extract<Profile, { kind: 'area' }>[] {
  const around = new Map(own.map((l) => [l, own.filter((o) => encloses(o, l))]));
  const solid = own.filter((l) => around.get(l)!.length % 2 === 0);
  return solid.map((l) => ({
    kind: 'area',
    key: l.key,
    holes: own.filter((h) => around.get(h)!.includes(l) && around.get(h)!.length === around.get(l)!.length + 1).map((h) => h.key),
  }));
}

export function applyTextCommand(doc: BilldDocument, cmd: TextCommand): Result {
  if (cmd.type === 'textToShapes') {
    const texts = doc.texts.filter((t) => !cmd.ids.includes(t.id));
    return texts.length < doc.texts.length ? { ok: true, doc: { ...doc, texts } } : { ok: false, error: 'No text picked' };
  }
  const wrong = checkText(cmd.spec);
  if (wrong) return { ok: false, error: wrong };
  const old = cmd.id === undefined ? undefined : doc.texts.find((t) => t.id === cmd.id);
  if (cmd.id !== undefined && !old) return { ok: false, error: 'That text is gone' };

  // Edited text stays on its layer; new text goes on the active one.
  const layer = old ? doc.sketch.curves[old.curves[0]!]!.layerId : doc.activeLayerId;
  const added = addCurves({ ...doc, activeLayerId: layer }, { type: 'addCurves', points: cmd.points, curves: cmd.curves }, true);
  if (!added.ok) return added;
  const curves = Object.keys(added.doc.sketch.curves).filter((id) => !doc.sketch.curves[id]);
  let next: BilldDocument = { ...added.doc, activeLayerId: doc.activeLayerId };
  const item: TextItem = { ...cmd.spec, id: old?.id ?? `X${next.nextId}`, curves };
  if (!old) return { ok: true, doc: { ...next, texts: [...doc.texts, item], nextId: next.nextId + 1 } };

  const removed = deleteCurves(next, { type: 'deleteCurves', ids: old.curves });
  if (!removed.ok) return removed;
  next = { ...removed.doc, texts: doc.texts.map((t) => (t === old ? item : t)) };
  return { ok: true, doc: repoint(next, ownLoops(doc, old), ownLoops(next, item)) };
}

function ownLoops(doc: BilldDocument, text: TextItem): Loop[] {
  const curves = Object.fromEntries(text.curves.map((id) => [id, doc.sketch.curves[id]!]));
  return loopsInText(findLoops({ ...doc, sketch: { points: doc.sketch.points, curves } }, true), text);
}

/**
 * Point features, toolpaths and stock at the new letters. Anything built on
 * all of the text gets all of the new text. Something built on just some
 * letters keeps those places when the letters still pair up one to one;
 * otherwise its shapes are gone and it asks to be picked again, rather than
 * quietly cutting a different letter.
 */
function repoint(doc: BilldDocument, before: readonly Loop[], after: readonly Loop[]): BilldDocument {
  const keys = (loops: readonly Loop[]) => loops.map((l) => l.key);
  const outside = (loops: readonly Loop[]) => loops.filter((l) => !loops.some((o) => encloses(o, l)));
  const [was, now] = [keys(before), keys(after)];
  const [wasOuter, nowOuter] = [keys(outside(before)), keys(outside(after))];
  const [wasAreas, nowAreas] = [letterAreas(before), letterAreas(after)];
  const old = new Set(was);
  const pair = new Map(was.length === now.length && wasOuter.length === nowOuter.length ? was.map((k, i) => [k, now[i]!]) : []);
  const one = (k: string) => pair.get(k) ?? k;
  /** Swap a run of old entries for new ones, where the first of them was. */
  const swap = <T>(list: readonly T[], isOld: (x: T) => boolean, to: readonly T[]): T[] => {
    const at = list.findIndex(isOld);
    return [...list.slice(0, at), ...to, ...list.slice(at).filter((x) => !isOld(x))];
  };
  const list = (ks: readonly string[]): readonly string[] => {
    const used = new Set(ks.filter((k) => old.has(k)));
    if (used.size === 0) return ks;
    const isOld = (k: string) => old.has(k);
    if (used.size === was.length) return swap(ks, isOld, now);
    if (used.size === wasOuter.length && wasOuter.every((k) => used.has(k))) return swap(ks, isOld, nowOuter);
    return ks.map(one);
  };
  const profiles = (ps: readonly Profile[]): readonly Profile[] => {
    const isOld = (p: Profile) => old.has(p.key);
    const used = ps.filter(isOld);
    let out = ps;
    const has = (kind: Profile['kind'], ks: readonly string[]) => ks.every((k) => used.some((p) => p.kind === kind && p.key === k));
    if (used.length > 0 && used.length === wasAreas.length && has('area', keysOf(wasAreas))) out = swap(ps, isOld, nowAreas);
    else if (used.length > 0 && used.every((p) => p.kind === 'shape') && has('shape', wasOuter)) {
      out = swap(ps, isOld, (used.length === was.length ? now : nowOuter).map((key): Profile => ({ kind: 'shape', key })));
    } else out = ps.map((p) => ({ ...p, key: one(p.key) }));
    return out.map((p) => (p.kind === 'area' ? { ...p, holes: list(p.holes) } : p));
  };
  const size = doc.stock?.size;
  return {
    ...doc,
    steps: doc.steps.map((s) => ({ ...s, profiles: profiles(s.profiles) })),
    toolpaths: doc.toolpaths.map((t) => (t.shapes ? { ...t, shapes: list(t.shapes) } : t)),
    stock: doc.stock && size?.kind === 'shape' ? { ...doc.stock, size: { ...size, key: one(size.key) } } : doc.stock,
  };
}

const keysOf = (ps: readonly Profile[]) => ps.map((p) => p.key);

/**
 * After any command: text that was moved, turned or evenly scaled as a whole
 * remembers its new place; deleted text goes; text whose letters were changed
 * any other way becomes plain shapes.
 */
export function keepTexts(before: BilldDocument, after: BilldDocument, cmd: { readonly type: string; readonly ids?: unknown; readonly m?: unknown }): BilldDocument {
  if (after.texts.length === 0 || after.sketch === before.sketch || cmd.type === 'setText') return after;
  const m = cmd.type === 'transformCurves' ? (cmd.m as Affine) : null;
  const picked = m ? new Set(cmd.ids as readonly string[]) : null;
  const texts = after.texts.flatMap((t): TextItem[] => {
    const curves = t.curves.map((id) => after.sketch.curves[id]);
    if (curves.some((c) => !c)) return [];
    const same = t.curves.every((id, i) => {
      const c = before.sketch.curves[id];
      return c && c === curves[i] && curvePointIds(c).every((p) => before.sketch.points[p] === after.sketch.points[p]);
    });
    if (same) return [t];
    if (!m || !t.curves.every((id) => picked!.has(id))) return [];
    const [a, b, c, d] = m;
    const k = Math.hypot(a, c);
    // Only a turn and an even scale: no mirror, no stretch.
    if (Math.abs(a - d) > 1e-9 * k || Math.abs(b + c) > 1e-9 * k) return [];
    const [x, y] = apply(m, [t.at.x, t.at.y]);
    const angle = t.angle + (Math.atan2(c, a) * 180) / Math.PI;
    return [{ ...t, at: { x, y }, angle: tidyAngle(angle), height: t.height * k, letterSpacing: t.letterSpacing * k }];
  });
  return texts.length === after.texts.length && texts.every((t, i) => t === after.texts[i]) ? after : { ...after, texts };
}

/** -180 to 180, without the crumbs that repeated turns leave. */
function tidyAngle(deg: number): number {
  const a = deg - 360 * Math.ceil((deg - 180) / 360);
  return Math.round(a * 1e9) / 1e9;
}
