// Turning what is selected in the sketch into what a build step works on, and back.
// A picked area keeps the holes it had when picked; a closed shape picked by its
// lines takes everything inside it. Text picked whole gives its letters, open
// where the letters are open.

import type { OpKind, Profile, TextItem } from './model';
import { encloses, loopsOf, loopsWithin, type Loop, type Region } from './regions';
import { letterAreas, loopsInText } from './textCommands';

/** Selection entries for areas are the area's key with this in front; the rest are curve ids. */
export const AREA = 'area:';

export function profilesFromSelection(selection: Iterable<string>, loops: readonly Loop[], regions: readonly Region[], texts: readonly TextItem[] = []): Profile[] {
  const out: Profile[] = [];
  const seen = new Set<string>();
  const curves = new Set<string>();
  const byKey = new Map(regions.map((r) => [r.key, r]));
  for (const id of selection) {
    if (id.startsWith(AREA)) {
      const r = byKey.get(id.slice(AREA.length));
      if (!r || seen.has('a' + r.key)) continue;
      seen.add('a' + r.key);
      out.push({ kind: 'area', key: r.key, holes: r.holes.map((h) => h.key) });
    } else curves.add(id);
  }
  for (const t of texts) {
    if (!t.curves.every((id) => curves.has(id))) continue;
    const own = loopsInText(loops, t);
    for (const l of own) seen.add('s' + l.key);
    for (const a of letterAreas(own)) if (!seen.has('a' + a.key)) out.push(a);
  }
  for (const l of loops) {
    if (!l.curveIds.every((id) => curves.has(id)) || seen.has('s' + l.key)) continue;
    seen.add('s' + l.key);
    out.push({ kind: 'shape', key: l.key });
  }
  return out;
}

/** The selection that shows a step's picks: its areas, and the lines of its shapes. */
export function selectionFromProfiles(profiles: readonly Profile[], loops: readonly Loop[]): Set<string> {
  const out = new Set<string>();
  const byKey = new Map(loops.map((l) => [l.key, l]));
  for (const p of profiles) {
    if (p.kind === 'area') out.add(AREA + p.key);
    else for (const id of byKey.get(p.key)?.curveIds ?? []) out.add(id);
  }
  return out;
}

/**
 * The closed shapes a toolpath starts with, from what is selected. `loops` are
 * all the sketch's loops. Shapes inside each other alternate (see
 * cam/plan.ts shapesRegion), so a pocket in a picked area lists its holes too.
 * A V-carve takes what is inside a picked shape too. An outside profile keeps only the outermost shapes.
 */
export function toolpathShapes(selection: ReadonlySet<string>, loops: readonly Loop[], regions: readonly Region[], op: OpKind): string[] {
  const areas = regions.filter((r) => selection.has(AREA + r.key));
  // Areas alternate among themselves: a ring and the disc inside it make the whole disc.
  const keys = new Set<string>();
  for (const r of areas) {
    for (const k of op === 'pocket' || op === 'vcarve' ? [r.key, ...r.holes.map((h) => h.key)] : [r.key]) {
      if (keys.has(k)) keys.delete(k);
      else keys.add(k);
    }
  }
  const areaKeys = new Set(areas.map((r) => r.key));
  for (const l of loopsOf(loops, selection)) {
    if (areaKeys.has(l.key)) continue;
    // A V-carve takes a shape with everything inside it, as clicking one does.
    for (const x of op === 'vcarve' ? loopsWithin(loops, l) : [l]) keys.add(x.key);
  }
  // Areas between crossing lines aren't shapes as drawn; they come with the areas.
  const drawn = new Set(loops.map((l) => l.key));
  const split = new Map(areas.flatMap((r) => [r.outer, ...r.holes]).filter((l) => !drawn.has(l.key)).map((l) => [l.key, l]));
  const picked = [...loops, ...split.values()].filter((l) => keys.has(l.key));
  if (op !== 'profileOutside') return picked.map((l) => l.key);
  return picked.filter((l) => !picked.some((o) => o !== l && encloses(o, l))).map((l) => l.key);
}
