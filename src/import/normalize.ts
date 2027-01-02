/**
 * Copyright 2026 Franja (Frank) Povazanj
 * Modified for BilldCAM, 2026: only the geometry helpers are kept, with stretched arcs added.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { segmentEndPoint, type Point, type Segment, type SketchProfile } from './profile'

export function isProfileDegenerate(profile: SketchProfile, epsilon = 1e-9): boolean {
  if (profile.segments.length === 0) {
    return true
  }

  if (profile.segments.length === 1 && profile.segments[0].type === 'circle') {
    const seg = profile.segments[0]
    return Math.abs(profile.start.x - seg.center.x) <= epsilon && Math.abs(profile.start.y - seg.center.y) <= epsilon
  }

  const points = [profile.start, ...profile.segments.map((segment) => segmentEndPoint(segment, profile.start))]
  return points.every((point) => Math.abs(point.x - points[0].x) <= epsilon && Math.abs(point.y - points[0].y) <= epsilon)
}

export interface AffineMatrix2D {
  a: number
  b: number
  c: number
  d: number
  e: number
  f: number
}

export function identityMatrix(): AffineMatrix2D {
  return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }
}

export function multiplyMatrix(left: AffineMatrix2D, right: AffineMatrix2D): AffineMatrix2D {
  return {
    a: left.a * right.a + left.c * right.b,
    b: left.b * right.a + left.d * right.b,
    c: left.a * right.c + left.c * right.d,
    d: left.b * right.c + left.d * right.d,
    e: left.a * right.e + left.c * right.f + left.e,
    f: left.b * right.e + left.d * right.f + left.f,
  }
}

export function applyMatrixToPoint(point: Point, matrix: AffineMatrix2D): Point {
  return {
    x: matrix.a * point.x + matrix.c * point.y + matrix.e,
    y: matrix.b * point.x + matrix.d * point.y + matrix.f,
  }
}

/** Part of an ellipse as Bézier curves: the points center + u cos t + v sin t, from t = `from` on. */
export function ellipticalArc(center: Point, u: Point, v: Point, from: number, sweep: number): { start: Point; segments: Segment[] } {
  // Eighths follow it to a few millionths of its size.
  const count = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 4) - 1e-9))
  const step = sweep / count
  const k = (4 / 3) * Math.tan(step / 4)
  const at = (t: number): Point => ({ x: center.x + u.x * Math.cos(t) + v.x * Math.sin(t), y: center.y + u.y * Math.cos(t) + v.y * Math.sin(t) })
  const slope = (t: number): Point => ({ x: v.x * Math.cos(t) - u.x * Math.sin(t), y: v.y * Math.cos(t) - u.y * Math.sin(t) })
  const segments = Array.from({ length: count }, (_, i): Segment => {
    const [t0, t1] = [from + i * step, from + (i + 1) * step]
    const [p, q, dp, dq] = [at(t0), at(t1), slope(t0), slope(t1)]
    return { type: 'bezier', control1: { x: p.x + k * dp.x, y: p.y + k * dp.y }, control2: { x: q.x - k * dq.x, y: q.y - k * dq.y }, to: q }
  })
  return { start: at(from), segments }
}

/** Whether circles are still circles after this: it stretches nothing. */
function keepsCircles({ a, b, c, d }: AffineMatrix2D): boolean {
  const x = Math.hypot(a, b)
  return Math.abs(x - Math.hypot(c, d)) <= 1e-6 * x && Math.abs(a * c + b * d) <= 1e-6 * x * x
}

/** The same profile with its circles and arcs as Bézier curves, which can be stretched. */
function withoutArcs(profile: SketchProfile): SketchProfile {
  let here = profile.start
  const segments = profile.segments.flatMap((segment): Segment[] => {
    const from = here
    here = segmentEndPoint(segment, profile.start)
    if (segment.type !== 'arc' && segment.type !== 'circle') return [segment]
    const { center } = segment
    const [x, y] = [from.x - center.x, from.y - center.y]
    const whole = 2 * Math.PI
    let sweep = whole
    if (segment.type === 'arc') {
      const turn = Math.atan2(here.y - center.y, here.x - center.x) - Math.atan2(y, x)
      sweep = segment.clockwise ? -((((-turn) % whole) + whole) % whole) : ((turn % whole) + whole) % whole
    }
    const pieces = ellipticalArc(center, { x, y }, { x: -y, y: x }, 0, sweep).segments
    // Ending just where it did, so it still meets what comes next.
    return [...pieces.slice(0, -1), { ...pieces[pieces.length - 1], to: here }]
  })
  return { ...profile, segments }
}

export function transformProfile(original: SketchProfile, matrix: AffineMatrix2D): SketchProfile {
  const profile = keepsCircles(matrix) ? original : withoutArcs(original)
  const transformPoint = (point: Point) => applyMatrixToPoint(point, matrix)
  const det = matrix.a * matrix.d - matrix.b * matrix.c
  const reflected = det < 0

  const segments: Segment[] = profile.segments.map((segment) => {
    if (segment.type === 'arc') {
      return {
        ...segment,
        to: transformPoint(segment.to),
        center: transformPoint(segment.center),
        clockwise: reflected ? !segment.clockwise : segment.clockwise,
      }
    }

    if (segment.type === 'bezier') {
      return {
        ...segment,
        to: transformPoint(segment.to),
        control1: transformPoint(segment.control1),
        control2: transformPoint(segment.control2),
      }
    }

    if (segment.type === 'circle') {
      return {
        ...segment,
        center: transformPoint(segment.center),
        to: transformPoint(segment.to),
      }
    }
    return {
      ...segment,
      to: transformPoint(segment.to),
    }
  })

  return {
    ...profile,
    start: transformPoint(profile.start),
    segments,
  }
}

