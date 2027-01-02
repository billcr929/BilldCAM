// File > Import: read an SVG or DXF file and turn it into one command that
// puts its drawing on a new layer named after the file.

import type { BilldDocument } from '../core/model';
import { openShapeCount } from '../core/nodes';
import type { Command } from '../core/commands';
import { importDrawing } from '../import/toSketch';

export const IMPORT_ACCEPT = '.svg,.dxf';

export interface ImportOutcome {
  cmd: Command;
  message: string;
  /** What the user should check, most important first. */
  notes: string[];
}

export function importCommand(text: string, fileName: string): ImportOutcome | string {
  let result;
  try {
    result = importDrawing(text, fileName);
  } catch (e) {
    return e instanceof Error ? e.message : 'Could not read the file';
  }
  if (result.curves.length === 0) return `Nothing to import in ${fileName}`;
  return {
    cmd: { type: 'importSketch', layerName: fileName, points: result.points, curves: result.curves },
    message: `Imported ${result.shapeCount} shape${result.shapeCount === 1 ? '' : 's'} from ${fileName}.`,
    notes: result.warnings,
  };
}

/** What to say once the drawing is in: how many shapes, how many aren't closed, and the first thing to check. */
export function importedMessage(out: ImportOutcome, doc: BilldDocument, ids: Iterable<string>): string {
  const open = openShapeCount(doc, ids);
  return [out.message, open > 0 ? `${open} open.` : '', out.notes[0] ?? ''].filter(Boolean).join(' ');
}
