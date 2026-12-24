// The switches in Settings. phases.ts puts them in the order they are to be tested.
// No imports, so the browser tests' settings can read it too.

export type SectionId =
  | 'simulator'
  | 'vectors'
  | 'leave'
  | 'ramps'
  | 'arcs'
  | 'nodes'
  | 'vcarve'
  | 'clearing'
  | 'variables'
  | 'patterns'
  | 'nesting'
  | 'boards'
  | 'sides'
  | 'trim'
  | 'dimensions'
  | 'text'
  | 'inlays'
  | 'trace'
  | 'clean'
  | 'fusion'
  | 'machines'
  | 'autosave'
  | 'bits'
  | 'twoSided'
  | 'relief'
  | 'endAt'
  | 'rest'
  | 'tiling'
  | 'ai';

export interface Section {
  readonly id: SectionId;
  readonly label: string;
  /** Sections it can't work without. */
  readonly needs?: readonly SectionId[];
}

export const SECTIONS: readonly Section[] = [
  { id: 'simulator', label: 'Simulator' },
  { id: 'vectors', label: 'Toolpaths from shapes' },
  { id: 'leave', label: 'Material to leave' },
  { id: 'ramps', label: 'Ramps' },
  { id: 'arcs', label: 'Arc moves (G2, G3)' },
  { id: 'nodes', label: 'Nodes and close shapes' },
  { id: 'vcarve', label: 'V-carve' },
  { id: 'clearing', label: 'V-carve clearing', needs: ['vcarve', 'ramps'] },
  { id: 'variables', label: 'Variables and parameter table' },
  { id: 'patterns', label: 'Patterns' },
  { id: 'nesting', label: 'Nesting' },
  { id: 'boards', label: 'Several stocks' },
  { id: 'sides', label: 'Side cuts', needs: ['boards'] },
  { id: 'trim', label: 'Trim' },
  { id: 'dimensions', label: 'Dimensions, constraints, fillets' },
  { id: 'text', label: 'Text' },
  { id: 'inlays', label: 'Inlays', needs: ['clearing', 'boards'] },
  { id: 'trace', label: 'Trace picture' },
  { id: 'clean', label: 'Clean up pictures', needs: ['trace'] },
  { id: 'fusion', label: 'Fusion import', needs: ['boards'] },
  { id: 'machines', label: 'GRBL, Mach4, LinuxCNC' },
  { id: 'autosave', label: 'Autosave' },
  { id: 'bits', label: 'More bit types, import, export' },
  { id: 'twoSided', label: 'Two-sided parts' },
  { id: 'relief', label: '3D carving', needs: ['bits'] },
  { id: 'endAt', label: 'End position' },
  { id: 'rest', label: 'Rest machining' },
  { id: 'tiling', label: 'Tiling (jobs longer than the machine)' },
  { id: 'ai', label: 'AI control' },
];
