// Starter tool library and materials. They carry no feeds or speeds: Bill's
// call (12-21) is that BilldCAM doesn't hand out cutting numbers. The user
// enters their own for each bit in the bit library (copied into the job) or on
// a toolpath, and G-code can't be saved while any are missing.

import type { Material, Tool, ToolType } from '../core/model';
import { MM_PER_INCH } from '../core/units';

const inch = (v: number) => v * MM_PER_INCH;

export const TOOLS: readonly Tool[] = [
  { id: 'em250', name: '1/4" Flat End Mill', type: 'flat', diameter: inch(0.25), flutes: 2, number: 1 },
  { id: 'em125', name: '1/8" Flat End Mill', type: 'flat', diameter: inch(0.125), flutes: 2, number: 2 },
];

function material(id: string, name: string): Material {
  return {
    id,
    name,
    pocketTool: 'em250',
    profileTool: 'em250',
    tools: TOOLS,
    cuts: [],
    tabWidth: inch(0.375),
    tabHeight: inch(0.125),
  };
}

export const MATERIALS: readonly Material[] = [material('hard-maple', 'Hard maple'), material('pine', 'Pine'), material('mdf', 'MDF'), material('birch-ply', 'Birch plywood')];

export function findMaterial(id: string): Material | undefined {
  return MATERIALS.find((m) => m.id === id);
}

export const TOOL_TYPES: readonly (readonly [ToolType, string])[] = [
  ['flat', 'End mill'],
  ['ball', 'Ball nose'],
  ['vbit', 'V-bit'],
];

/** The bit list as shown everywhere: grouped by type, smallest first, then by name. */
export function toolGroups(tools: readonly Tool[]): { type: ToolType; label: string; tools: Tool[] }[] {
  return TOOL_TYPES.map(([type, label]) => ({
    type,
    label,
    tools: tools.filter((t) => t.type === type).sort((a, b) => a.diameter - b.diameter || a.name.localeCompare(b.name)),
  })).filter((g) => g.tools.length > 0);
}
