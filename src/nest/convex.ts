// Convex pieces and their Minkowski sums, in whole micrometres. The nester
// needs, for two parts A and B, every position of B where the two overlap
// (the "no-fit" area, A ⊕ −B). For convex shapes that is quick and exact, so
// parts are cut into convex pieces first and the results are joined up.

import type { Path64 } from 'clipper2-ts';

type P = { readonly x: number; readonly y: number };

const cross = (a: P, b: P, c: P) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

export function areaOf(p: readonly P[]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length]!;
    a += p[i]!.x * q.y - q.x * p[i]!.y;
  }
  return a / 2;
}

/** Counter-clockwise convex hull, without points on straight edges. */
export function hull(points: readonly P[]): Path64 {
  const s = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const half = (list: readonly P[]) => {
    const out: P[] = [];
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2]!, out[out.length - 1]!, p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(s), ...half(s.reverse())].map((p) => ({ x: p.x, y: p.y }));
}

function clean(poly: readonly P[]): P[] {
  const out = poly.filter((p, i) => {
    const q = poly[(i + 1) % poly.length]!;
    return p.x !== q.x || p.y !== q.y;
  });
  return areaOf(out) < 0 ? out.reverse() : out;
}

function inTriangle(a: P, b: P, c: P, p: P): boolean {
  return cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;
}

/** Ear clipping. Null when the outline is too tangled to cut up. */
function triangles(p: readonly P[]): number[][] | null {
  const left = p.map((_, i) => i);
  const out: number[][] = [];
  while (left.length > 3) {
    let cut = false;
    for (let k = 0; k < left.length; k++) {
      const i = left[(k + left.length - 1) % left.length]!;
      const j = left[k]!;
      const l = left[(k + 1) % left.length]!;
      const c = cross(p[i]!, p[j]!, p[l]!);
      if (c < 0) continue;
      // A point on a straight edge just goes away.
      if (c > 0) {
        const same = (q: P, r: P) => q.x === r.x && q.y === r.y;
        const blocked = left.some((n) => {
          if (n === i || n === j || n === l) return false;
          const q = p[n]!;
          return !same(q, p[i]!) && !same(q, p[j]!) && !same(q, p[l]!) && inTriangle(p[i]!, p[j]!, p[l]!, q);
        });
        if (blocked) continue;
        out.push([i, j, l]);
      }
      left.splice(k, 1);
      cut = true;
      break;
    }
    if (!cut) return null;
  }
  if (cross(p[left[0]!]!, p[left[1]!]!, p[left[2]!]!) > 0) out.push(left);
  return out;
}

/**
 * Cut a simple outline into convex pieces that together cover exactly the
 * same area. An outline that can't be cut up becomes its hull, which only
 * ever keeps other parts further away.
 */
export function convexPieces(outline: readonly P[]): Path64[] {
  const p = clean(outline);
  if (p.length < 3) return [];
  const tris = triangles(p);
  const total = areaOf(p);
  if (!tris || Math.abs(tris.reduce((s, t) => s + areaOf(t.map((i) => p[i]!)), 0) - total) > 1e-6 * total) return [hull(p)];
  // Join neighbours back together while the result stays convex.
  const polys = tris;
  for (let a = 0; a < polys.length; a++) {
    for (let b = a + 1; b < polys.length; b++) {
      const A = polys[a]!;
      const B = polys[b]!;
      const i = A.findIndex((v, k) => {
        const m = B.indexOf(v);
        return m >= 0 && B[(m + B.length - 1) % B.length] === A[(k + 1) % A.length];
      });
      if (i < 0) continue;
      const m = B.indexOf(A[i]!);
      // Walk A from the shared edge's end round to its start, then the rest of B.
      const joined = [
        ...Array.from({ length: A.length }, (_, k) => A[(i + 1 + k) % A.length]!),
        ...Array.from({ length: B.length - 2 }, (_, k) => B[(m + 1 + k) % B.length]!),
      ];
      const convex = joined.every((v, k) => cross(p[v]!, p[joined[(k + 1) % joined.length]!]!, p[joined[(k + 2) % joined.length]!]!) >= 0);
      if (!convex) continue;
      polys[a] = joined;
      polys.splice(b, 1);
      b = a;
    }
  }
  return polys.map((ids) => hull(ids.map((i) => p[i]!)));
}

/** Every a − b for a in A and b in B, both convex and counter-clockwise. */
export function convexDiff(A: Path64, B: Path64): Path64 {
  const neg = B.map((q) => ({ x: -q.x, y: -q.y }));
  const lowest = (q: readonly P[]) => q.reduce((m, r, i) => (r.y < q[m]!.y || (r.y === q[m]!.y && r.x < q[m]!.x) ? i : m), 0);
  const i0 = lowest(A);
  const j0 = lowest(neg);
  const out: Path64 = [];
  let i = 0;
  let j = 0;
  while (i < A.length || j < neg.length) {
    const a = A[(i0 + i) % A.length]!;
    const b = neg[(j0 + j) % neg.length]!;
    out.push({ x: a.x + b.x, y: a.y + b.y });
    const a2 = A[(i0 + i + 1) % A.length]!;
    const b2 = neg[(j0 + j + 1) % neg.length]!;
    const turn = (a2.x - a.x) * (b2.y - b.y) - (a2.y - a.y) * (b2.x - b.x);
    if (i >= A.length) j++;
    else if (j >= neg.length) i++;
    else {
      if (turn >= 0) i++;
      if (turn <= 0) j++;
    }
  }
  return out;
}
