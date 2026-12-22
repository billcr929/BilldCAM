// What a job file holds that this version of BilldCAM didn't take in: settings
// from a newer version, or from one with other features. Found by comparing the
// file with the job as this version would save it, so nothing has to be listed
// here when a feature is added.

import type { BilldDocument } from './model';
import { FILE_EXTENSION, serializeDocument } from './file';

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Nothing is lost by leaving out an empty list. */
const isEmpty = (v: unknown) => v === null || v === '' || (typeof v === 'object' && Object.keys(v!).length === 0);

/** Repaired on open rather than read (see parseDocument). */
const REPAIRED = new Set(['nextId', 'activeLayerId']);

/** Names for settings of other versions whose own name doesn't say enough. */
const NAMES: Record<string, string> = { exprs: 'equations', side: 'cut from the other side', texts: 'editable text', start: 'starting values' };

const BITS = 'Bits';

/** leaveSides → "leave sides" */
const words = (key: string) => NAMES[key] ?? key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();

/** The settings in `text` that `doc`, read from it, doesn't have: one line per place, such as "Pocket1: leave sides". */
export function unreadSettings(text: string, doc: BilldDocument): string[] {
  const places = new Map<string, Set<string>>();
  const add = (place: string, key: string) => places.set(place, (places.get(place) ?? new Set()).add(words(key)));

  const walk = (file: unknown, kept: unknown, place: string, key: string) => {
    if (Array.isArray(file)) {
      if (!Array.isArray(kept)) return add(place, key);
      file.forEach((v, i) => (i < kept.length ? walk(v, kept[i], place, key) : add(place, key)));
    } else if (isObject(file)) {
      if (!isObject(kept)) return add(place, key);
      // Layers, steps and toolpaths are told apart by name; a job can carry a long bit list, so bits share one line.
      const here = key === 'tools' ? BITS : typeof file.name === 'string' && file.name ? file.name : place;
      for (const [k, v] of Object.entries(file)) {
        if (k in kept) walk(v, kept[k], here, k);
        else if (!isEmpty(v)) add(here, k);
      }
    } else if (typeof file !== 'number' && file !== kept) add(place, key);
    // Numbers are skipped: they are read or refused, and equations may work them out again.
  };

  const file = JSON.parse(text) as Json;
  const kept = JSON.parse(serializeDocument(doc)) as Json;
  for (const [k, v] of Object.entries(file)) {
    if (REPAIRED.has(k)) continue;
    if (k === 'sketch' && isObject(v) && isObject(kept.sketch)) {
      // Points no curve uses are dropped on purpose.
      for (const [part, items] of Object.entries(v)) {
        if (part !== 'points') walk({ [part]: items }, kept.sketch, 'Sketch', part);
        else if (isObject(items)) {
          const points = kept.sketch.points as Json;
          for (const [id, p] of Object.entries(items)) if (id in points) walk(p, points[id], 'Sketch', 'points');
        }
      }
    } else if (!(k in kept)) {
      if (!isEmpty(v)) add('Job', k);
    } else walk(v, kept[k], k === 'stock' ? 'Stock setup' : 'Job', k);
  }
  // Bits last: what they lose matters least to the parts.
  const order = [...places].sort(([a], [b]) => Number(a === BITS) - Number(b === BITS));
  return order.map(([place, keys]) => `${place}: ${[...keys].join(', ')}`);
}

/** Where to suggest saving a job opened as a copy: next to the original, under a different name. */
export function copyPath(path: string): string {
  const base = path.replace(new RegExp(`\\.${FILE_EXTENSION}$`, 'i'), '');
  return `${base}${base.endsWith(' (copy)') ? ' 2' : ' (copy)'}.${FILE_EXTENSION}`;
}
