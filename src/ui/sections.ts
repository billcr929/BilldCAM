// The parts of the app that can be switched on one at a time in Settings
// while they are being tested. Switches only show or hide the
// way in to a part and choose what new work starts with. They never touch a
// job: whatever a job already uses stays available in it.

import { createContext } from 'react';
import { MACHINES, type PostDefinition } from '../cam/post';
import type { BilldDocument, Toolpath } from '../core/model';
import { allToolpaths } from '../core/setups';
import { SECTIONS, type SectionId } from './sectionList';

export { SECTIONS, type Section, type SectionId } from './sectionList';

export type Sections = ReadonlySet<SectionId>;

export const ALL_SECTIONS: Sections = new Set(SECTIONS.map((s) => s.id));
/** What a new computer starts with. */
export const DEFAULT_SECTIONS: Sections = new Set<SectionId>(['simulator']);

/** What the panels may show: switched on, or used by the open job. */
export const SectionsContext = createContext<Sections>(ALL_SECTIONS);

export const labelsOf = (ids: Iterable<SectionId>): string => {
  const has = new Set(ids);
  return SECTIONS.filter((s) => has.has(s.id)).map((s) => s.label).join(', ');
};

/** The sections with everything they need. */
export function withNeeds(ids: Iterable<SectionId>): Sections {
  const out = new Set<SectionId>();
  const add = (id: SectionId): void => {
    if (out.has(id)) return;
    out.add(id);
    SECTIONS.find((s) => s.id === id)?.needs?.forEach(add);
  };
  for (const id of ids) add(id);
  return out;
}

/** Switch one on with what it needs, or off with what needs it. */
export function toggleSection(on: Sections, id: SectionId): Sections {
  if (!on.has(id)) return withNeeds([...on, id]);
  return new Set([...on].filter((x) => !withNeeds([x]).has(id)));
}

/** The sections the job's own content comes from. */
export function sectionsUsed(doc: BilldDocument): Sections {
  const used = new Set<SectionId>();
  const mark = (id: SectionId, when: boolean) => when && used.add(id);
  const toolpaths = allToolpaths(doc);
  const stocks = [doc.stock, ...(doc.boards ?? []).map((b) => b.setup?.stock)].flatMap((s) => s ?? []);
  const cuts = new Set(toolpaths.map((t) => t.toolId));
  mark('leave', toolpaths.some((t) => t.leaveSides !== undefined || t.leaveBottom !== undefined || t.exprs?.leaveSides !== undefined || t.exprs?.leaveBottom !== undefined));
  mark('ramps', toolpaths.some((t) => ramps(t.op) && !t.plungeStraight));
  mark('vcarve', toolpaths.some((t) => t.op === 'vcarve'));
  mark('clearing', toolpaths.some((t) => t.clears !== undefined));
  mark('rest', toolpaths.some((t) => t.rest !== undefined));
  mark('variables', doc.variables.length > 0);
  mark('patterns', doc.patterns.length > 0);
  mark('nesting', doc.sheets !== undefined || (doc.boards ?? []).some((b) => b.setup?.sheets));
  mark('boards', doc.boards !== undefined);
  mark('sides', stocks.some((s) => s.size.kind === 'side'));
  mark('dimensions', Object.keys(doc.constraints).length > 0 || doc.fillets.length > 0);
  mark('text', doc.texts.length > 0);
  mark('inlays', (doc.inlays?.length ?? 0) > 0);
  mark('twoSided', stocks.some((s) => s.twoSided) || doc.steps.some((s) => s.side === 'bottom') || toolpaths.some((t) => t.side === 'bottom'));
  mark('tiling', stocks.some((s) => s.tiling));
  mark('endAt', stocks.some((s) => s.endAt));
  mark('relief', (doc.reliefs?.length ?? 0) > 0);
  mark('bits', stocks.some((s) => s.material.tools.some((t) => cuts.has(t.id) && !BASIC_BITS.has(t.type))));
  return withNeeds(used);
}

/** Bit types that were there before the section for more of them. */
export const BASIC_BITS: ReadonlySet<string> = new Set(['flat', 'ball', 'vbit']);

const ramps = (op: Toolpath['op']) => op !== 'vcarve' && op !== 'relief3dFinish';

/** A new toolpath goes straight down while ramps are off. */
export function startToolpath<T extends { readonly op: Toolpath['op'] }>(spec: T, sections: Sections): T & { plungeStraight?: true } {
  return sections.has('ramps') || !ramps(spec.op) ? spec : { ...spec, plungeStraight: true };
}

/** The machine G-code is written for: Mach3 while the others are off, and arcs as short lines while those are. Like the machine, this isn't kept in the job. */
export function machineFor(picked: PostDefinition, sections: Sections): PostDefinition {
  const m = sections.has('machines') ? picked : MACHINES[0]!;
  if (sections.has('arcs')) return m;
  // G91.1 only says how arcs are written, so it goes with them.
  return { ...m, motion: { ...m.motion, arcInterpolation: false }, program: { ...m.program, header: m.program.header.filter((l) => l !== 'G91.1') } };
}

const KEY = 'billdcam.sections.v1';

/** The switches belong to this computer, not to a job. */
export function loadSections(): Sections {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (!Array.isArray(saved)) return DEFAULT_SECTIONS;
    return withNeeds([...ALL_SECTIONS].filter((id) => saved.includes(id)));
  } catch {
    return DEFAULT_SECTIONS;
  }
}

export function saveSections(on: Sections): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([...on]));
  } catch {
    // Storage may be off; the switches last until the app closes.
  }
}
