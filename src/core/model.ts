// The BilldCAM document: the single source of truth.
//
// Rule (approved by Bill): there is one model. The 2D and 3D views only
// draw it and send commands (see commands.ts). No view keeps its own copy
// of anything that belongs in the job file.

import type { Units } from './units';

export interface Layer {
  readonly id: string;
  readonly name: string;
  /** CSS hex colour, e.g. #1E2124 */
  readonly color: string;
  readonly visible: boolean;
  readonly locked: boolean;
}

export interface BilldDocument {
  /** File format version, bumped when the .billd layout changes. */
  readonly version: 1;
  readonly units: Units;
  /** Top of the list first, as shown in the Layers panel. */
  readonly layers: readonly Layer[];
  readonly activeLayerId: string;
  /** Next number used to make ids, so commands stay repeatable. */
  readonly nextId: number;
}

export const LAYER_COLORS = [
  '#1E2124',
  '#177274',
  '#B4532A',
  '#3B5BA9',
  '#7A4FA0',
  '#4F7A28',
  '#A0306B',
  '#8A929C',
] as const;

/** A new, blank job: one layer, inches, nothing drawn, no stock. */
export function createDocument(units: Units = 'in'): BilldDocument {
  return {
    version: 1,
    units,
    layers: [{ id: 'L1', name: 'Layer 1', color: LAYER_COLORS[0], visible: true, locked: false }],
    activeLayerId: 'L1',
    nextId: 2,
  };
}

export function findLayer(doc: BilldDocument, id: string): Layer | undefined {
  return doc.layers.find((l) => l.id === id);
}
