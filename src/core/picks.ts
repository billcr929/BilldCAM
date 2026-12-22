// Turning what is selected in the sketch into what a build step works on, and back.
// A picked area keeps the holes it had when picked; a closed shape picked by its
// lines takes everything inside it. Text picked whole gives its letters, open
// where the letters are open.

import type { Profile, TextItem } from './model';
import type { Loop, Region } from './regions';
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
