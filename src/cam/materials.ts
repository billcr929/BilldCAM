// Starter tool library and materials. These are the numbers a new stock setup
// starts from; every toolpath can change them, and the job keeps its own copy.
// They are conservative starting points for a hobby router, not tested values
// for any one machine (spec: "starter material numbers added later").

import type { Material, Tool, ToolCut } from '../core/model';
import { MM_PER_INCH } from '../core/units';

const inch = (v: number) => v * MM_PER_INCH;

export const TOOLS: readonly Tool[] = [
  { id: 'em250', name: '1/4" Flat End Mill', type: 'flat', diameter: inch(0.25), flutes: 2, number: 1 },
  { id: 'em125', name: '1/8" Flat End Mill', type: 'flat', diameter: inch(0.125), flutes: 2, number: 2 },
];

/** Feeds in inches per minute, depths in inches, for readability; stored in mm. */
function cut(toolId: string, rpm: number, ipm: number, plungeIpm: number, stepdownIn: number, stepover: number): ToolCut {
  return { toolId, rpm, feed: inch(ipm), plunge: inch(plungeIpm), stepdown: inch(stepdownIn), stepover };
}

function material(id: string, name: string, cuts: ToolCut[]): Material {
  return {
    id,
    name,
    pocketTool: 'em250',
    profileTool: 'em250',
    tools: TOOLS,
    cuts,
    tabWidth: inch(0.375),
    tabHeight: inch(0.125),
  };
}

export const MATERIALS: readonly Material[] = [
  material('hard-maple', 'Hard maple', [cut('em250', 18000, 60, 20, 0.125, 0.4), cut('em125', 18000, 40, 12, 0.0625, 0.4)]),
  material('pine', 'Pine', [cut('em250', 18000, 80, 25, 0.15, 0.4), cut('em125', 18000, 50, 15, 0.075, 0.4)]),
  material('mdf', 'MDF', [cut('em250', 18000, 90, 30, 0.15, 0.4), cut('em125', 18000, 55, 15, 0.075, 0.4)]),
  material('birch-ply', 'Birch plywood', [cut('em250', 18000, 70, 20, 0.125, 0.4), cut('em125', 18000, 45, 12, 0.0625, 0.4)]),
];

export function findMaterial(id: string): Material | undefined {
  return MATERIALS.find((m) => m.id === id);
}
