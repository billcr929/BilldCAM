// Splines as Bézier curves, for files that carry them: DXF and Fusion's.

type Vec = readonly [number, number]

export interface BezierPiece {
  readonly a: Vec
  readonly c1: Vec
  readonly c2: Vec
  readonly b: Vec
}

/** A spline: its degree, knots and control points, and their weights if it has any. */
interface Spline {
  readonly degree: number
  readonly knots: readonly number[]
  readonly points: readonly Vec[]
  readonly weights: readonly number[] | undefined
}

/** Position and direction at u, using the piece between knots i and i + 1. */
function evalSpline({ degree, knots, points, weights }: Spline, u: number, i: number): { p: Vec; d: Vec } {
  // Weighted points, so curves with weights need no special case.
  const h = Array.from({ length: degree + 1 }, (_, j) => {
    const at = i - degree + j
    const w = weights?.[at] ?? 1
    return [points[at]![0] * w, points[at]![1] * w, w]
  })
  let slope = [0, 0, 0]
  for (let r = 1; r <= degree; r++) {
    if (r === degree) {
      const s = degree / (knots[i + 1]! - knots[i]!)
      slope = h[degree]!.map((v, x) => (v - h[degree - 1]![x]!) * s)
    }
    for (let j = degree; j >= r; j--) {
      const lo = knots[i - degree + j]!
      const f = (u - lo) / (knots[j + 1 + i - r]! - lo)
      h[j] = h[j]!.map((v, x) => h[j - 1]![x]! * (1 - f) + v * f)
    }
  }
  const [x, y, w] = h[degree] as [number, number, number]
  const p: Vec = [x / w, y / w]
  return { p, d: [(slope[0]! - p[0] * slope[2]!) / w, (slope[1]! - p[1] * slope[2]!) / w] }
}

/** Point t (0 to 1) of the way along a Bézier curve. */
function pointOn({ a, c1, c2, b }: BezierPiece, t: number): Vec {
  const s = 1 - t
  const at = (k: 0 | 1) => s * s * s * a[k] + 3 * s * s * t * c1[k] + 3 * s * t * t * c2[k] + t * t * t * b[k]
  return [at(0), at(1)]
}

/** Bézier curves that stay within `fit` of the spline. */
export function splineBeziers(degree: number, knots: readonly number[], points: readonly Vec[], weights: readonly number[] | undefined, fit: number): BezierPiece[] {
  const spline = { degree, knots, points, weights }
  const out: BezierPiece[] = []
  const follow = (i: number, u0: number, u1: number, depth: number) => {
    const [s, e] = [evalSpline(spline, u0, i), evalSpline(spline, u1, i)]
    const h = (u1 - u0) / 3
    const c: BezierPiece = { a: s.p, c1: [s.p[0] + s.d[0] * h, s.p[1] + s.d[1] * h], c2: [e.p[0] - e.d[0] * h, e.p[1] - e.d[1] * h], b: e.p }
    const off = [0.2, 0.4, 0.5, 0.6, 0.8].some((t) => {
      const [p, q] = [pointOn(c, t), evalSpline(spline, u0 + (u1 - u0) * t, i).p]
      return Math.hypot(p[0] - q[0], p[1] - q[1]) > fit
    })
    if (off && depth < 12) {
      const mid = (u0 + u1) / 2
      follow(i, u0, mid, depth + 1)
      follow(i, mid, u1, depth + 1)
    } else out.push(c)
  }
  for (let i = degree; i < points.length; i++) if (knots[i + 1]! - knots[i]! > 1e-12) follow(i, knots[i]!, knots[i + 1]!, 0)
  return out
}
