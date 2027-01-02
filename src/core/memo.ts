// Remembering answers that take a while to work out. The model, the areas and
// the toolpaths are all worked out again after every edit, and most of what goes
// into them hasn't changed. Nothing here changes an answer: a remembered one is
// only given back for exactly the same question.

import type { Path64, Paths64 } from 'clipper2-ts';

/**
 * Remembers the last few answers of a pure function, by the things the answer
 * depends on. They are compared with ===, which works because documents are
 * never changed in place: an edit makes new objects for what it touches and
 * keeps the rest.
 */
export function remember<A extends readonly unknown[], R>(keep: number, dependsOn: (...args: A) => readonly unknown[], work: (...args: A) => R): (...args: A) => R {
  const last: { on: readonly unknown[]; r: R }[] = [];
  return (...args) => {
    const on = dependsOn(...args);
    const i = last.findIndex((e) => e.on.length === on.length && e.on.every((v, k) => v === on[k]));
    if (i === 0) return last[0]!.r;
    // The one just used goes in front, so the one dropped is the longest unused.
    const hit = i > 0 ? last.splice(i, 1)[0]! : { on, r: work(...args) };
    last.unshift(hit);
    if (last.length > keep) last.pop();
    return hit.r;
  };
}

/** One question about flat areas: which one (`op`), its numbers, and its areas. */
interface Asked<R> {
  readonly op: string;
  readonly areas: readonly Paths64[];
  readonly r: R;
  readonly size: number;
}

function mix(h: number, v: number): number {
  h = Math.imul(h ^ v, 0x9e3779b1);
  return h ^ (h >>> 15);
}

const samePath = (a: Path64, b: Path64) => a === b || (a.length === b.length && a.every((p, i) => p.x === b[i]!.x && p.y === b[i]!.y));
const sameArea = (a: Paths64, b: Paths64) => a === b || (a.length === b.length && a.every((p, i) => samePath(p, b[i]!)));

/**
 * Remembers answers to questions about flat areas by the areas' corners, up to
 * `most` corners in all (questions and answers together). Two questions with the
 * same short number are told apart by comparing every corner.
 */
export class AreaMemo {
  private readonly known = new Map<number, Asked<unknown>[]>();
  /** Oldest first. */
  private readonly order = new Map<Asked<unknown>, number>();
  private total = 0;

  constructor(private readonly most: number) {}

  /** `sizeOf` counts the corners in an answer. */
  ask<R>(op: string, areas: readonly Paths64[], work: () => R, sizeOf: (r: R) => number): R {
    let h = 17;
    let size = 0;
    for (let i = 0; i < op.length; i++) h = mix(h, op.charCodeAt(i));
    for (const area of areas) {
      h = mix(h, area.length + 0x1000);
      for (const path of area) {
        h = mix(h, path.length);
        size += path.length;
        for (const p of path) h = mix(mix(h, p.x), p.y);
      }
    }
    const here = this.known.get(h);
    const hit = here?.find((e) => e.op === op && e.areas.length === areas.length && e.areas.every((a, i) => sameArea(a, areas[i]!)));
    if (hit) {
      this.order.delete(hit);
      this.order.set(hit, h);
      return hit.r as R;
    }
    const r = work();
    size += sizeOf(r);
    if (size > this.most / 2) return r;
    const entry: Asked<R> = { op, areas, r, size };
    // Read again: `work` may have asked other questions.
    const list = this.known.get(h);
    if (list) list.push(entry);
    else this.known.set(h, [entry]);
    this.order.set(entry, h);
    this.total += size;
    for (const [old, at] of this.order) {
      if (this.total <= this.most) break;
      this.order.delete(old);
      this.total -= old.size;
      const left = this.known.get(at)!.filter((e) => e !== old);
      if (left.length) this.known.set(at, left);
      else this.known.delete(at);
    }
    return r;
  }
}

export const corners = (area: Paths64): number => area.reduce((n, p) => n + p.length, 0);
