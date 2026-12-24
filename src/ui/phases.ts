// The phase checklist in Settings: every part of the app in the order it is to
// be tried, what it does and a project to try it with. Parts with a switch take
// their name from the section list. Being on this list changes nothing by itself.

import { SECTIONS, type SectionId } from './sectionList';

export interface Piece {
  readonly id: string;
  readonly label: string;
  readonly does: string;
  /** A project to try it with. The guide has the steps for most. */
  readonly test?: string;
  /** Its switch. Without one it is always on, or not built yet. */
  readonly section?: SectionId;
  readonly building?: true;
}

export interface Phase {
  readonly id: string;
  readonly label: string;
  readonly test?: string;
  readonly pieces: readonly Piece[];
}

const part = (section: SectionId, does: string, test?: string): Piece => ({ id: section, section, label: SECTIONS.find((s) => s.id === section)!.label, does, test });
const always = (id: string, label: string, does: string, test: string): Piece => ({ id, label, does, test });
const building = (id: string, label: string, does: string): Piece => ({ id, label, does, building: true });

export const PHASES: readonly Phase[] = [
  {
    id: 'first-cuts',
    label: 'First cuts',
    test: 'Coaster',
    pieces: [
      always('sketch', 'Drawing', 'Lines, arcs, circles, rectangles, polygons, curves and offsets, on layers.', 'Coaster'),
      always('build', 'Extrude, cut, carve', 'Builds the drawing up or down in 3D, from the toolbar or the arrow beside a shape.', 'Round stand'),
      always('stock', 'Stock setup', 'Stock size, material, X/Y zero, Z zero and safe Z.', 'Coaster'),
      always('cam', 'Pockets, outlines, holes', 'Toolpaths worked out from the 3D part, and Mach3 G-code.', 'Coaster'),
      part('simulator', 'Plays the job or any G-code file with a moving bit, and lists crashes and gouges.', 'Coaster'),
    ],
  },
  {
    id: 'from-shapes',
    label: 'Toolpaths from shapes',
    test: 'Fit test',
    pieces: [
      part('vectors', 'Toolpaths straight from picked shapes, with nothing built in 3D.', 'Coaster, no 3D'),
      part('leave', 'Leaves wood on the sides or bottom of a cut. A minus number cuts extra.', 'Fit test'),
    ],
  },
  {
    id: 'moves-bits',
    label: 'Ramps, arcs and bits',
    test: 'Coaster again',
    pieces: [
      part('ramps', 'The bit slopes into the wood instead of plunging.', 'Coaster with ramps'),
      part('arcs', 'Curves go out as G2 and G3. Off, they are short lines.', 'Coaster, compare two files'),
      always('library', 'Bit library', 'Your bits, with starting values and your own numbers for each material.', 'Add one of your bits'),
    ],
  },
  {
    id: 'svg',
    label: 'SVG import and nodes',
    test: 'One stake outline',
    pieces: [
      always('import', 'SVG and DXF import', 'Brings in shapes from a file, at size.', 'Garden stake'),
      part('nodes', 'Moves, adds and deletes nodes, and closes gaps in shapes.', 'Leaf'),
    ],
  },
  {
    id: 'v-carving',
    label: 'V-carving',
    test: 'Garden stakes',
    pieces: [
      part('vcarve', 'V-bit carving that gets deeper where the shape is wider.', 'Ring'),
      part('clearing', 'An end mill clears the wide flat areas before the V-bit.', 'Sunk panel'),
    ],
  },
  {
    id: 'sheets',
    label: 'Variables, patterns and nesting',
    test: 'Small box',
    pieces: [
      part('variables', 'Named sizes and equations in any number box, and a table of them.', 'Tray'),
      part('patterns', 'Rows, grids and circles of shapes that stay editable.', 'Bit holder'),
      part('nesting', 'Fits parts onto as few sheets as it can.', 'Tags'),
      part('boards', 'More than one stock in a job, each with its own setup and G-code.', 'Base and lid'),
    ],
  },
  {
    id: 'sizes-text',
    label: 'Trim, dimensions and text',
    test: 'Shelf bracket, shop sign',
    pieces: [
      part('trim', 'Cuts lines back to where they cross.', 'Trivet'),
      part('dimensions', 'Sizes and rules that hold the drawing, fillets, dog bones and T-bones.', 'Shelf bracket'),
      part('text', 'Text that stays editable, for carving or cutting.', 'Shop sign'),
    ],
  },
  {
    id: 'joined-parts',
    label: 'Inlays, Fusion and more sides',
    test: 'Inlay star coaster',
    pieces: [
      part('inlays', 'Makes a pocket and its matching plug from one shape.', 'Pocket and plug'),
      part('fusion', 'Opens flat parts and sketches sent from Fusion 360.', 'Hinge plate'),
      part('sides', 'Stands a part on edge in its own stock to cut its side.', 'Holes in the edge of a board'),
      part('twoSided', 'Cuts both faces, lined up by a corner or by dowels.', 'Block'),
    ],
  },
  {
    id: 'the-rest',
    label: 'Machines, pictures and 3D',
    test: 'Dome',
    pieces: [
      part('endAt', 'Where the bit goes when a job is done.', 'Park the bit'),
      part('machines', 'G-code for GRBL, Mach4 and LinuxCNC. Off, it is for Mach3.', 'Compare files'),
      part('autosave', 'Keeps a copy as you work and offers it after a crash.', 'Recover a job'),
      part('bits', 'Ball nose, tapered, form and more bits, and bit files in and out.', 'Move a bit'),
      part('trace', 'Turns a picture into shapes.', 'Star'),
      part('clean', 'Removes the background and enlarges a picture before tracing.', 'Photo of a logo'),
      part('relief', 'Roughs and finishes an STL model.', 'Dome'),
      part('ai', 'Lets an AI app on this computer draw in the open job.', 'Coaster drawn by an AI'),
    ],
  },
  {
    id: 'being-built',
    label: 'Being built',
    pieces: [
      building('rest', 'Rest machining', 'A small bit cuts only what a bigger one left.'),
      building('tiling', 'Tiling', 'Cuts jobs longer than the machine, one length at a time.'),
      building('speed', 'Faster big jobs', 'Toolpaths worked out in the background, so the window stays quick.'),
    ],
  },
];

/** The sections a phase has switches for. */
export const switchesOf = (phase: Phase): SectionId[] => phase.pieces.flatMap((p) => p.section ?? []);
/** Pieces there is something of to try. */
export const readyIn = (phase: Phase): Piece[] => phase.pieces.filter((p) => !p.building);

/** The pieces the user has ticked as tested, and the day of each. */
export type Tested = Readonly<Record<string, string>>;

/** Tick a piece, or take its tick away. */
export function tick(tested: Tested, id: string, today: Date): Tested {
  const { [id]: had, ...rest } = tested;
  return had === undefined ? { ...rest, [id]: today.toISOString() } : rest;
}

/** The first phase with something left to test. */
export const currentPhase = (tested: Tested): Phase => PHASES.find((p) => readyIn(p).some((x) => !tested[x.id])) ?? PHASES[0]!;
