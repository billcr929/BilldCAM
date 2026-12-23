// Areas between crossing lines are named by which way the lines cross
// (areas.ts), and a mirror turns that round: after a flip the old name can mean
// the area next door. So everything picked by such a name gets the name of the
// area that now is where the picked one went.

import { isSplit, loopTable, splitLoops } from './areas';
import type { Affine } from './editCommands';
import { apply } from './editCommands';
import { keyCurves, mapHoleKey } from './keys';
import type { BilldDocument, Profile } from './model';
import { insidePoint, pointInPolygon, type Loop } from './regions';
import { changeSetups, mapSame } from './setups';

/** A name no area can have, so what used it turns red and asks to be picked again. */
const gone = (key: string) => key.replace(/\[[^\]]*\]/g, '[?|?]');

/** `after` is the job once `ids` were moved by the mirror `m`. */
export function followFlip(before: BilldDocument, after: BilldDocument, ids: readonly string[], m: Affine): BilldDocument {
  const moved = new Set(ids);
  const own = (id: string) => id.split('~')[0]!;
  const scale = Math.abs(m[0] * m[3] - m[1] * m[2]);
  let was: ReturnType<typeof loopTable> | null = null;
  let now: Loop[] | null = null;
  const names = new Map<string, string>();
  const find = (key: string): string => {
    const curves = keyCurves(key);
    if (!curves.some((id) => moved.has(id) || moved.has(own(id)))) return key;
    // Only part of it was flipped: which area is meant now can't be told.
    if (!curves.every((id) => moved.has(id) || moved.has(own(id)))) return gone(key);
    was ??= loopTable(before);
    const old = was.get(key);
    if (!old) return gone(key);
    now ??= splitLoops(after, true);
    const p = apply(m, insidePoint(old));
    const here = now.filter((l) => pointInPolygon(p, l.polygon)).sort((a, b) => a.area - b.area)[0];
    return here && Math.abs(here.area - scale * old.area) <= 1e-3 * scale * old.area + 1e-3 ? here.key : gone(key);
  };
  const rename = (key: string): string => {
    if (!isSplit(key)) return key;
    if (!names.has(key)) names.set(key, find(key));
    return names.get(key)!;
  };
  const list = (keys: readonly string[]) => mapSame(keys, rename);
  const profile = (p: Profile): Profile => {
    const key = rename(p.key);
    const holes = p.kind === 'area' ? list(p.holes) : null;
    if (key === p.key && (p.kind === 'shape' || holes === p.holes)) return p;
    return p.kind === 'shape' ? { ...p, key } : { ...p, key, holes: holes! };
  };
  const steps = mapSame(after.steps, (s) => {
    const profiles = mapSame(s.profiles, profile);
    return profiles === s.profiles ? s : { ...s, profiles };
  });
  return changeSetups(steps === after.steps ? after : { ...after, steps }, {
    toolpaths: (ts) =>
      mapSame(ts, (t) => {
        const shapes = t.shapes && list(t.shapes);
        const key = mapHoleKey(t.key, rename);
        return shapes === t.shapes && key === t.key ? t : { ...t, key, ...(shapes ? { shapes } : {}) };
      }),
    stock: (s) => (s.size.kind === 'shape' && rename(s.size.key) !== s.size.key ? { ...s, size: { ...s.size, key: rename(s.size.key) } } : s),
    inlays: list,
  });
}
