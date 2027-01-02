// Offset for areas bounded by crossing lines: the outline is made of pieces of
// curves, so it is put together here and then offset like any closed shape.

import { areaParts } from './areas';
import type { BilldDocument } from './model';
import { mergeAdds, offsetPath, pathCommand, type Corners, type Seg } from './offset';
import type { AddCurves } from './sketchCommands';

/** Offset the outlines of these areas. `d` > 0 is outward. Returns the new curves, or an error message. */
export function offsetAreas(doc: BilldDocument, keys: readonly string[], d: number, corners: Corners): AddCurves | string {
  const adds: AddCurves[] = [];
  for (const key of keys) {
    const parts = areaParts(doc, key);
    if (!parts) return 'Offset needs closed shapes';
    const path: Seg[] = [];
    for (const { curve: c, back } of parts) {
      if (c.kind === 'line') path.push(back ? { kind: 'line', a: c.b, b: c.a } : { kind: 'line', a: c.a, b: c.b });
      else if (c.kind === 'arc') {
        const [a0, a1] = [c.a0, c.a0 + c.sweep];
        path.push(back ? { kind: 'arc', c: c.center, r: c.r, a0: a1, a1: a0, ccw: false } : { kind: 'arc', c: c.center, r: c.r, a0, a1, ccw: true });
      } else return 'Offset of curves comes later; lines and arcs only for now';
    }
    const out = offsetPath(path, d, corners);
    if (typeof out === 'string') return out;
    adds.push(pathCommand(out));
  }
  return adds.length > 0 ? mergeAdds(adds) : 'No shapes selected';
}
