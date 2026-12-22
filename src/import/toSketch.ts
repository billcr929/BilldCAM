// Turn shapes read from an SVG or DXF file into one BilldCAM command that
// adds them to the sketch, joined end to end where they meet.

import { importDxfString, inspectDxfString } from './dxf'
import { transformProfile } from './normalize'
import type { Point, Segment, SketchProfile } from './profile'
import { importSvgString, inspectSvgString } from './svg'
import type { ImportedShape } from './types'

/** Same shape as BilldCAM's AddCurves command, kept local so this folder stands alone. */
export type ImportPoint = { x: number; y: number }
export type ImportCurve =
  | { kind: 'line'; a: number; b: number }
  | { kind: 'arc'; center: number; start: number; end: number }
  | { kind: 'circle'; center: number; r: number }
  | { kind: 'bezier'; a: number; c1: number; c2: number; b: number }

export interface ImportResult {
  points: ImportPoint[]
  curves: ImportCurve[]
  warnings: string[]
  shapeCount: number
}

export type ImportFormat = 'svg' | 'dxf'

export function formatOf(fileName: string): ImportFormat | null {
  const ext = fileName.toLowerCase().split('.').pop()
  return ext === 'svg' || ext === 'dxf' ? ext : null
}

/** Read an SVG or DXF file's text. All lengths come back in millimetres, Y up. */
export function importDrawing(text: string, fileName: string): ImportResult {
  const format = formatOf(fileName)
  if (!format) throw new Error('Only SVG and DXF files can be imported')
  const inspection = format === 'svg' ? inspectSvgString(text) : inspectDxfString(text)
  const context = { fileName, targetUnits: 'mm' as const }
  const parsed = format === 'svg' ? importSvgString(text, context) : importDxfString(text, context)
  const warnings = [...inspection.warnings, ...parsed.warnings]
  let shapes: ImportedShape[] = parsed.shapes

  // SVG measures Y downward; flip it so the drawing is the right way up, with its corner on X0 Y0.
  if (format === 'svg' && shapes.length > 0) {
    let minX = Infinity
    let maxY = -Infinity
    for (const s of shapes) {
      for (const p of extremePoints(s.profile)) {
        minX = Math.min(minX, p.x)
        maxY = Math.max(maxY, p.y)
      }
    }
    shapes = shapes.map((s) => ({ ...s, profile: transformProfile(s.profile, { a: 1, b: 0, c: 0, d: -1, e: -minX, f: maxY }) }))
  }

  const points: ImportPoint[] = []
  const curves: ImportCurve[] = []
  for (const s of shapes) addProfile(s.profile, points, curves)
  if (!inspection.unitsReliable && format === 'svg') {
    warnings.unshift('No units in the file: check the size.')
  }
  return { points, curves, warnings: [...new Set(warnings)], shapeCount: shapes.length }
}

/** Points that include the profile's leftmost, rightmost, lowest and highest. */
function extremePoints(p: SketchProfile): Point[] {
  const out = [p.start]
  let from = p.start
  for (const s of p.segments) {
    if (s.type === 'circle') {
      const r = Math.hypot(from.x - s.center.x, from.y - s.center.y)
      out.push({ x: s.center.x - r, y: s.center.y - r }, { x: s.center.x + r, y: s.center.y + r })
      continue
    }
    if (s.type === 'bezier') {
      const at = (a: number, b: number, c: number, d: number, t: number) =>
        (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * d
      for (const k of ['x', 'y'] as const) {
        for (const t of turningPoints(from[k], s.control1[k], s.control2[k], s.to[k])) {
          out.push({ x: at(from.x, s.control1.x, s.control2.x, s.to.x, t), y: at(from.y, s.control1.y, s.control2.y, s.to.y, t) })
        }
      }
    }
    out.push(s.to)
    from = s.to
  }
  return out
}

/** Where a cubic's value stops rising or falling, strictly between its ends. */
function turningPoints(p0: number, p1: number, p2: number, p3: number): number[] {
  const a = p3 - 3 * p2 + 3 * p1 - p0
  const b = 2 * (p2 - 2 * p1 + p0)
  const c = p1 - p0
  const roots: number[] = []
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) > 1e-12) roots.push(-c / b)
  } else {
    const d = b * b - 4 * a * c
    if (d >= 0) roots.push((-b + Math.sqrt(d)) / (2 * a), (-b - Math.sqrt(d)) / (2 * a))
  }
  return roots.filter((t) => t > 0 && t < 1)
}

/** Pieces shorter than this (mm) are rounding crumbs in the file, not artwork. */
const CRUMB = 1e-3

const near = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) < CRUMB

function addProfile(profile: SketchProfile, points: ImportPoint[], curves: ImportCurve[]) {
  const add = (p: Point) => {
    points.push({ x: p.x, y: p.y })
    return points.length - 1
  }
  // Drop crumbs first: a line back to the point it starts from, or a curve that never leaves it.
  const segments: Segment[] = []
  let at = profile.start
  for (const seg of profile.segments) {
    if (seg.type !== 'circle') {
      const still = near(at, seg.to) && (seg.type === 'line' || (seg.type === 'bezier' && near(at, seg.control1) && near(at, seg.control2)))
      if (still) continue
      at = seg.to
    }
    segments.push(seg)
  }
  const first = add(profile.start)
  let here = first
  let herePt = profile.start
  segments.forEach((seg, i) => {
    if (seg.type === 'circle') {
      const r = Math.hypot(herePt.x - seg.center.x, herePt.y - seg.center.y)
      if (r > CRUMB) curves.push({ kind: 'circle', center: add(seg.center), r })
      return
    }
    // The last piece of a closed shape ends exactly on the first point.
    const closes = i === segments.length - 1 && (profile.closed || near(seg.to, profile.start))
    const end = closes ? first : add(seg.to)
    const endPt = closes ? profile.start : seg.to
    if (seg.type === 'line') {
      if (here !== end) curves.push({ kind: 'line', a: here, b: end })
    } else if (seg.type === 'bezier') curves.push({ kind: 'bezier', a: here, c1: add(seg.control1), c2: add(seg.control2), b: end })
    else addArc(herePt, endPt, seg.center, seg.clockwise, here, end, points, curves)
    here = end
    herePt = endPt
  })
}

/**
 * Arcs are stored counter-clockwise with both ends on the circle. When a
 * file's arc ends are at slightly different radii, it becomes Bézier pieces
 * that follow it closely instead.
 */
function addArc(from: Point, to: Point, center: Point, clockwise: boolean, a: number, b: number, points: ImportPoint[], curves: ImportCurve[]) {
  const r0 = Math.hypot(from.x - center.x, from.y - center.y)
  const r1 = Math.hypot(to.x - center.x, to.y - center.y)
  if (r0 < 1e-9) return
  if (Math.abs(r0 - r1) <= 1e-7 * Math.max(1, r0)) {
    points.push({ x: center.x, y: center.y })
    const c = points.length - 1
    curves.push(clockwise ? { kind: 'arc', center: c, start: b, end: a } : { kind: 'arc', center: c, start: a, end: b })
    return
  }
  const t0 = Math.atan2(from.y - center.y, from.x - center.x)
  let t1 = Math.atan2(to.y - center.y, to.x - center.x)
  if (clockwise) while (t1 >= t0) t1 -= 2 * Math.PI
  else while (t1 <= t0) t1 += 2 * Math.PI
  const n = Math.max(1, Math.ceil(Math.abs(t1 - t0) / (Math.PI / 2)))
  let prev = a
  for (let i = 0; i < n; i++) {
    const ta = t0 + ((t1 - t0) * i) / n
    const tb = t0 + ((t1 - t0) * (i + 1)) / n
    const ra = r0 + ((r1 - r0) * i) / n
    const rb = r0 + ((r1 - r0) * (i + 1)) / n
    const k = (4 / 3) * Math.tan((tb - ta) / 4)
    const pa = { x: center.x + ra * Math.cos(ta), y: center.y + ra * Math.sin(ta) }
    const pb = { x: center.x + rb * Math.cos(tb), y: center.y + rb * Math.sin(tb) }
    points.push({ x: pa.x - k * ra * Math.sin(ta), y: pa.y + k * ra * Math.cos(ta) })
    const c1 = points.length - 1
    points.push({ x: pb.x + k * rb * Math.sin(tb), y: pb.y - k * rb * Math.cos(tb) })
    const c2 = points.length - 1
    let next = b
    if (i < n - 1) {
      points.push(pb)
      next = points.length - 1
    }
    curves.push({ kind: 'bezier', a: prev, c1, c2, b: next })
    prev = next
  }
}
