// The bits and materials a new library starts with. The common bits come with
// one cautious set of starting values each, for any wood (Bill's call, 12-22);
// materials carry no numbers of their own. The user's numbers always win.

import type { CutNumbers, Material, Tool, ToolType } from '../core/model';
import { MM_PER_INCH } from '../core/units';

const inch = (v: number) => v * MM_PER_INCH;

/**
 * Starting values from chip load arithmetic: feed = spindle × flutes × chip
 * load. Rules of thumb for wood allow a chip load near 2.5% of the diameter and
 * a pass as deep as the bit's radius; these stay at half of that or less, for
 * light machines. Not taken from any maker's chart.
 */
function startingValues(type: ToolType, diameterIn: number, flutes: number): CutNumbers {
  const rpm = diameterIn >= 0.75 ? 10000 : 14000;
  const chip = Math.min(0.012 * diameterIn, 0.003);
  // Rounded down to a whole 5 in/min.
  const feed = Math.floor((rpm * flutes * chip) / 5 + 1e-9) * 5;
  return { rpm, feed: inch(feed), plunge: inch(feed / 4), stepdown: inch(Math.min(diameterIn / 4, 0.0625)), stepover: type === 'flat' ? 0.4 : 0.1 };
}

function bit(id: string, name: string, type: ToolType, diameterIn: number, number: number, angle?: number): Tool {
  return { id, name, type, diameter: inch(diameterIn), flutes: 2, number, ...(angle ? { angle } : {}), start: startingValues(type, diameterIn, 2) };
}

export const TOOLS: readonly Tool[] = [
  bit('em250', '1/4" Flat End Mill', 'flat', 0.25, 1),
  bit('em125', '1/8" Flat End Mill', 'flat', 0.125, 2),
  bit('em063', '1/16" Flat End Mill', 'flat', 0.0625, 3),
  bit('sf1000', '1" Surfacing', 'flat', 1, 4),
  bit('bn125', '1/8" Ball Nose', 'ball', 0.125, 5),
  bit('bn250', '1/4" Ball Nose', 'ball', 0.25, 6),
  bit('vb60', '60° V-bit', 'vbit', 0.5, 7, 60),
  bit('vb90', '90° V-bit', 'vbit', 0.5, 8, 90),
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

export const MATERIALS: readonly Material[] = [material('hard-maple', 'Hard maple'), material('pine', 'Pine'), material('cedar', 'Cedar'), material('mdf', 'MDF'), material('birch-ply', 'Birch plywood')];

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
