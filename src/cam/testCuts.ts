// Turns generated moves into the G-code a machine would get, for the V-carve
// and inlay tests to simulate.

import type { Tool } from '../core/model';
import type { Move } from './moves';
import { writeProgram } from './post';
import type { SimProgram } from './sim';

/** Height of the material's top in these tests, and of rapid moves. */
export const TOP = 10;
export const SAFE = TOP + 5;

export const vbit = (angle: number, diameter: number): Tool => ({ id: 'v', name: 'V-bit', type: 'vbit', diameter, angle, flutes: 2, number: 3 });
export const flatMill = (r: number): Tool => ({ id: 'm', name: 'End mill', type: 'flat', diameter: 2 * r, flutes: 2, number: 1 });

/** The moves as the G-code file a machine would get. */
export function program(moves: readonly Move[], tool: Tool): SimProgram[] {
  if (!moves.length) return [];
  const gcode = writeProgram({
    programName: 'test',
    units: 'mm',
    zero: { x: 0, y: 0, z: TOP },
    safe: SAFE,
    operations: [{ name: 'Carve', tool, cut: { rpm: 18000, feed: 1000, plunge: 500, stepdown: 1, stepover: 0.4 }, moves }],
  });
  return [{ gcode, toolRadius: tool.diameter / 2, ...(tool.type === 'vbit' ? { vAngle: tool.angle! } : {}) }];
}
