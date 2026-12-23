// The side setups of a job: stock for a part stood up to cut one of its sides.

import { distToSegment, type Vec } from './geometry';
import { keyCurves } from './keys';
import type { BilldDocument, SideSize } from './model';

/** Every side setup's size, the open one's too. */
export function sideSizes(doc: BilldDocument): SideSize[] {
  const sizes = [doc.stock?.size, ...(doc.boards ?? []).map((b) => b.setup?.stock.size)];
  return sizes.flatMap((s) => (s?.kind === 'side' ? [s] : []));
}

/** The curves that show parts from the side. They follow the part, so nothing else may move them. */
export function sideCurves(doc: BilldDocument): ReadonlySet<string> {
  return new Set(sideSizes(doc).flatMap((s) => s.curves));
}

export interface SideEdge {
  readonly id: string;
  readonly a: Vec;
  readonly b: Vec;
}

/** The side a click means: the nearest edge. A click on a wall in 3D lies on its edge, seen from above. */
export function nearestSide(edges: readonly SideEdge[], p: Vec): SideEdge | null {
  let best: SideEdge | null = null;
  let least = Infinity;
  for (const e of edges) {
    const d = distToSegment(p, e.a, e.b);
    if (d < least) [best, least] = [e, d];
  }
  return best;
}

/** The size a new side setup starts with; followSides works out the rest. */
export const newSide = (edge: string, x: number, y: number): SideSize => ({ kind: 'side', edge, turned: false, margin: 0, x, y, w: 0, l: 0, h: 0, curves: [] });

/** What the part on this edge is called: the step that made it. */
export function partOfEdge(doc: BilldDocument, edge: string): string | null {
  return doc.steps.find((s) => s.kind === 'extrude' && s.enabled && s.profiles.some((p) => keyCurves(p.key).includes(edge)))?.name ?? null;
}
