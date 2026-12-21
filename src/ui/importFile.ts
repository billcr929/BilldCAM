// File > Import: read an SVG or DXF file and turn it into one command that
// puts its drawing on a new layer named after the file.

import type { Command } from '../core/commands';
import { importDrawing } from '../import/toSketch';

export const IMPORT_ACCEPT = '.svg,.dxf';

export interface ImportOutcome {
  cmd: Command;
  message: string;
}

export function importCommand(text: string, fileName: string): ImportOutcome | string {
  let result;
  try {
    result = importDrawing(text, fileName);
  } catch (e) {
    return e instanceof Error ? e.message : 'Could not read the file';
  }
  if (result.curves.length === 0) return `Nothing to import in ${fileName}`;
  const extra = result.warnings[0] ? ` ${result.warnings[0]}` : '';
  return {
    cmd: { type: 'importSketch', layerName: fileName, points: result.points, curves: result.curves },
    message: `Imported ${result.shapeCount} shape${result.shapeCount === 1 ? '' : 's'} from ${fileName}.${extra}`,
  };
}
