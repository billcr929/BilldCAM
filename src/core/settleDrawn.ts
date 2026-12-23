// The last part of every command: the sketch comes in line with its dimensions
// and constraints, dimensions and corners that follow a variable take its new
// value, and patterns make their copies again.
//
// Constraints work on what was drawn. The copies of a pattern are left out and
// made again from the originals after. A line drawn from a copy is held to it:
// the copy can't move, so the line does.

import { applyConstraintCommand } from './constraintCommands';
import { applyFilletCommand } from './fillets';
import type { DrawnValue } from './formulas';
import type { BilldDocument } from './model';
import { drawnOnly, patternOf, repeatPatterns } from './patterns';
import { settle, type SettleOptions } from './settle';

/** `values`: new sizes for dimensions and corners that come from an equation. */
export function settleDrawn(before: BilldDocument, after: BilldDocument, values: readonly DrawnValue[], opts: SettleOptions = {}): BilldDocument | string {
  let doc = after;
  if (Object.keys(after.constraints).length > 0 || after.fillets.length > 0) {
    const same = after.sketch === before.sketch && after.patterns === before.patterns;
    const now = drawnOnly(after);
    const was = drawnOnly(before);
    const r = settle(was, same ? { ...now, sketch: was.sketch } : now, opts);
    if (!r.ok) return r.error;
    const sized = resized(r.doc, values);
    if (typeof sized === 'string') return sized;
    // Nothing moved: keep the drawing as it was, so nothing has to be worked out again.
    if (sized.sketch !== was.sketch || after.patterns !== before.patterns || after.fillets !== before.fillets) doc = sized;
    else doc = { ...sized, sketch: after.sketch, fillets: after.fillets };
  }
  if (doc.sketch === before.sketch && doc.patterns === before.patterns && doc.fillets === before.fillets) return doc;
  const repeated = repeatPatterns(doc);
  if (typeof repeated === 'string' || Object.keys(repeated.constraints).length === 0) return repeated;

  // Lines drawn from a copy that has just moved come along, and may move an original in turn.
  const drawn = drawnOnly(repeated);
  if (!Object.keys(drawn.sketch.points).some((id) => patternOf(drawn, id))) return repeated;
  const again = settle({ ...drawn, sketch: { ...drawn.sketch } }, drawn);
  if (!again.ok) return again.error;
  return again.doc.sketch === drawn.sketch ? repeated : repeatPatterns(again.doc);
}

/** One after the other, so each size grows the way it does when it is typed. */
function resized(doc: BilldDocument, values: readonly DrawnValue[]): BilldDocument | string {
  for (const v of values) {
    const r =
      v.of === 'dimension'
        ? applyConstraintCommand(doc, { type: 'setDimension', id: v.id, value: v.value, expr: v.expr })
        : applyFilletCommand(doc, { type: 'setFillet', id: v.id, size: v.value, expr: v.expr });
    if (!r.ok) return `${v.label}: ${r.error}`;
    doc = r.doc;
  }
  return doc;
}
