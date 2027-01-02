/**
 * Copyright 2026 Franja (Frank) Povazanj
 * Modified for BilldCAM, 2026: text import removed; imports point at BilldCAM's profile shim;
 * px, pt and other SVG units, style sheets, hidden artwork, clones, skews, squashed circles and
 * packed arc flags are read the way a browser reads them.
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

import { circleProfile, convertLength, polygonProfile, type Point, type Segment, type SketchProfile } from './profile'
import {
  identityMatrix,
  isProfileDegenerate,
  multiplyMatrix,
  transformProfile,
  type AffineMatrix2D,
} from './normalize'
import type { ImportContext, ImportedShape, ImportInspection, ImportParseResult } from './types'

const KAPPA = 0.5522847498307936
const SVG_PATH_AUTO_CLOSE_EPSILON = 1e-6
const SVG_SILENT_TAGS = new Set([
  'defs',
  'desc',
  'metadata',
  'namedview',
  'sodipodi:namedview',
  'style',
  'title',
])

/** SVG measures in px, 96 to the inch, unless the file says otherwise. */
const PX_PER_INCH = 96
const PX_PER_UNIT: Record<string, number> = {
  '': 1,
  px: 1,
  pt: PX_PER_INCH / 72,
  pc: PX_PER_INCH / 6,
  in: PX_PER_INCH,
  mm: PX_PER_INCH / 25.4,
  cm: PX_PER_INCH / 2.54,
  q: PX_PER_INCH / 101.6,
}

const SVG_GROUP_TAGS = new Set(['svg', 'g', 'a', 'switch'])

interface SvgUnitContext {
  sourceUnits: ImportContext['targetUnits']
  targetUnits: ImportContext['targetUnits']
  userUnitScale: number
}

interface SvgPresentationContext {
  fill: string | null
  stroke: string | null
  fontSize: number
  fontFamily: string | null
  fontWeight: string | null
  fontStyle: string | null
  textAnchor: 'start' | 'middle' | 'end'
  /** Cumulative effective opacity (product of ancestor opacities). */
  opacity: number
  /** Inherited fill-opacity (CSS inheritance). */
  fillOpacity: number
  /** Inherited stroke-opacity (CSS inheritance). */
  strokeOpacity: number
}

function convertSvgUserValue(value: number, units: SvgUnitContext): number {
  return convertLength(value * units.userUnitScale, units.sourceUnits, units.targetUnits)
}

function splitLength(value: string | null | undefined): { value: number; unit: string } | null {
  const match = /^\s*([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*([a-zA-Z%]*)\s*$/.exec(value ?? '')
  return match ? { value: Number.parseFloat(match[1]), unit: match[2].toLowerCase() } : null
}

/** A size on the <svg> element, as a real-world length. `real` is false for px and bare numbers. */
function parseRootLength(value: string | null | undefined): { value: number; units: ImportContext['targetUnits']; real: boolean } | null {
  const length = splitLength(value)
  if (!length || length.value <= 0) return null
  if (length.unit === 'mm') return { value: length.value, units: 'mm', real: true }
  if (length.unit === 'cm') return { value: length.value * 10, units: 'mm', real: true }
  const px = PX_PER_UNIT[length.unit]
  if (px === undefined) return null
  return { value: (length.value * px) / PX_PER_INCH, units: 'inch', real: length.unit !== '' && length.unit !== 'px' }
}

/** A length inside the drawing. Units there are multiples of the drawing's own px. */
function parseSvgLength(value: string | null | undefined, units: SvgUnitContext): number {
  const length = splitLength(value)
  if (!length) return 0
  const px = PX_PER_UNIT[length.unit]
  return px === undefined ? 0 : convertSvgUserValue(length.value * px, units)
}

function parseTransform(transformText: string | null | undefined, units: SvgUnitContext): AffineMatrix2D {
  if (!transformText) {
    return identityMatrix()
  }

  const transformPattern = /([a-zA-Z]+)\(([^)]*)\)/g
  let matrix = identityMatrix()

  for (const match of transformText.matchAll(transformPattern)) {
    const [, operation, rawArgs] = match
    const args = rawArgs
      .split(/[\s,]+/)
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => Number.parseFloat(entry))
      .filter((entry) => Number.isFinite(entry))

    let next = identityMatrix()
    switch (operation) {
      case 'translate':
        next = {
          a: 1,
          b: 0,
          c: 0,
          d: 1,
          e: convertSvgUserValue(args[0] ?? 0, units),
          f: convertSvgUserValue(args[1] ?? 0, units),
        }
        break
      case 'scale':
        next = { a: args[0] ?? 1, b: 0, c: 0, d: args[1] ?? args[0] ?? 1, e: 0, f: 0 }
        break
      case 'rotate': {
        const angle = ((args[0] ?? 0) * Math.PI) / 180
        const cos = Math.cos(angle)
        const sin = Math.sin(angle)
        const cx = convertSvgUserValue(args[1] ?? 0, units)
        const cy = convertSvgUserValue(args[2] ?? 0, units)
        next = multiplyMatrix(
          multiplyMatrix(
            { a: 1, b: 0, c: 0, d: 1, e: cx, f: cy },
            { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 },
          ),
          { a: 1, b: 0, c: 0, d: 1, e: -cx, f: -cy },
        )
        break
      }
      case 'skewX':
        next = { a: 1, b: 0, c: Math.tan(((args[0] ?? 0) * Math.PI) / 180), d: 1, e: 0, f: 0 }
        break
      case 'skewY':
        next = { a: 1, b: Math.tan(((args[0] ?? 0) * Math.PI) / 180), c: 0, d: 1, e: 0, f: 0 }
        break
      case 'matrix':
        next = {
          a: args[0] ?? 1,
          b: args[1] ?? 0,
          c: args[2] ?? 0,
          d: args[3] ?? 1,
          e: convertSvgUserValue(args[4] ?? 0, units),
          f: convertSvgUserValue(args[5] ?? 0, units),
        }
        break
      default:
        continue
    }

    matrix = multiplyMatrix(matrix, next)
  }

  return matrix
}

function parseStyleProperties(styleText: string | null | undefined): Map<string, string> {
  if (!styleText) {
    return new Map()
  }

  return new Map(
    styleText
      .split(';')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const separatorIndex = entry.indexOf(':')
        if (separatorIndex < 0) {
          return null
        }
        const key = entry.slice(0, separatorIndex).trim().toLowerCase()
        const value = entry.slice(separatorIndex + 1).replace(/!\s*important/i, '').trim()
        return key && value ? [key, value] : null
      })
      .filter((entry): entry is [string, string] => entry !== null),
  )
}

function presentationValue(element: Element, key: string): string | null {
  // Inline style takes precedence over presentation attributes per SVG/CSS cascade.
  const styles = parseStyleProperties(element.getAttribute('style'))
  const styleValue = styles.get(key.toLowerCase())
  if (styleValue) {
    return styleValue
  }

  const attributeValue = element.getAttribute(key)
  if (attributeValue && attributeValue.trim()) {
    return attributeValue.trim()
  }

  return null
}

function parseOpacityNumber(value: string | null | undefined): number {
  if (!value) {
    return 1
  }

  const trimmed = value.trim()
  if (trimmed === '') {
    return 1
  }

  const parsed = Number.parseFloat(trimmed)
  if (!Number.isFinite(parsed)) {
    return 1
  }

  return Math.max(0, Math.min(1, parsed))
}

function parseAlphaComponent(value: string): number {
  if (value.endsWith('%')) {
    return Number.parseFloat(value) / 100
  }
  return Number.parseFloat(value)
}

function colorHasAlphaZero(rawValue: string): boolean {
  const trimmed = rawValue.trim()

  // 8-digit hex with alpha 00
  if (/^#[0-9a-fA-F]{8}$/.test(trimmed)) {
    return trimmed.slice(7, 9).toLowerCase() === '00'
  }

  const lower = trimmed.toLowerCase()

  // Modern syntax: rgba(r g b / a), rgb(r g b / a), hsla(h s% l% / a), hsl(h s% l% / a)
  const slashMatch = lower.match(/(?:rgba?|hsla?)\([^)]*\/\s*([\d.]+%?)\s*\)$/)
  if (slashMatch) {
    return parseAlphaComponent(slashMatch[1]) <= 0
  }

  // Comma syntax: rgba(r, g, b, a), hsla(h, s%, l%, a)
  const commaMatch = lower.match(/(?:rgba|hsla)\([^,]+,[^,]+,[^,]+,\s*([\d.]+%?)\s*\)$/)
  if (commaMatch) {
    return parseAlphaComponent(commaMatch[1]) <= 0
  }

  return false
}

function hasVisiblePaint(
  paintValue: string | null | undefined,
  effectiveOpacity: number = 1,
  componentOpacity: number = 1,
): boolean {
  if (!paintValue) {
    return false
  }

  const normalized = paintValue.trim().toLowerCase()
  if (normalized === '' || normalized === 'none' || normalized === 'transparent') {
    return false
  }

  if (effectiveOpacity <= 0 || componentOpacity <= 0) {
    return false
  }

  if (colorHasAlphaZero(paintValue)) {
    return false
  }

  return true
}

function resolvePresentationContext(
  element: Element,
  inherited: SvgPresentationContext,
  units: SvgUnitContext,
): SvgPresentationContext {
  const fill = presentationValue(element, 'fill') ?? inherited.fill
  const stroke = presentationValue(element, 'stroke') ?? inherited.stroke
  const fontFamily = presentationValue(element, 'font-family') ?? inherited.fontFamily
  const fontWeight = presentationValue(element, 'font-weight') ?? inherited.fontWeight
  const fontStyle = presentationValue(element, 'font-style') ?? inherited.fontStyle

  const fontSizeValue = presentationValue(element, 'font-size')
  const fontSize = fontSizeValue ? parseSvgLength(fontSizeValue, units) : inherited.fontSize

  const textAnchorValue = (presentationValue(element, 'text-anchor') ?? inherited.textAnchor).toLowerCase()
  const textAnchor = textAnchorValue === 'middle' || textAnchorValue === 'end' ? textAnchorValue : 'start'

  // opacity is not inherited — each element defaults to 1, but the visual
  // effect compounds multiplicatively through the ancestor chain.
  const localOpacityValue = presentationValue(element, 'opacity')
  const localOpacity = localOpacityValue !== null ? parseOpacityNumber(localOpacityValue) : 1
  const opacity = inherited.opacity * localOpacity

  // fill-opacity and stroke-opacity are inherited CSS properties.
  const fillOpacityValue = presentationValue(element, 'fill-opacity')
  const fillOpacity = fillOpacityValue !== null ? parseOpacityNumber(fillOpacityValue) : inherited.fillOpacity

  const strokeOpacityValue = presentationValue(element, 'stroke-opacity')
  const strokeOpacity = strokeOpacityValue !== null ? parseOpacityNumber(strokeOpacityValue) : inherited.strokeOpacity

  return {
    fill,
    stroke,
    fontSize,
    fontFamily,
    fontWeight,
    fontStyle,
    textAnchor,
    opacity,
    fillOpacity,
    strokeOpacity,
  }
}

function lineProfile(start: Point, end: Point): SketchProfile {
  return {
    start,
    segments: [{ type: 'line', to: end }],
    closed: false,
  }
}

function polylineProfile(points: Point[], closed: boolean): SketchProfile | null {
  if (points.length < 2) {
    return null
  }
  if (closed && points.length >= 3) {
    return polygonProfile(points)
  }
  return {
    start: points[0],
    segments: points.slice(1).map((point) => ({ type: 'line' as const, to: point })),
    closed: false,
  }
}

function ellipseProfile(cx: number, cy: number, rx: number, ry: number): SketchProfile {
  return {
    start: { x: cx + rx, y: cy },
    closed: true,
    segments: [
      {
        type: 'bezier',
        control1: { x: cx + rx, y: cy + ry * KAPPA },
        control2: { x: cx + rx * KAPPA, y: cy + ry },
        to: { x: cx, y: cy + ry },
      },
      {
        type: 'bezier',
        control1: { x: cx - rx * KAPPA, y: cy + ry },
        control2: { x: cx - rx, y: cy + ry * KAPPA },
        to: { x: cx - rx, y: cy },
      },
      {
        type: 'bezier',
        control1: { x: cx - rx, y: cy - ry * KAPPA },
        control2: { x: cx - rx * KAPPA, y: cy - ry },
        to: { x: cx, y: cy - ry },
      },
      {
        type: 'bezier',
        control1: { x: cx + rx * KAPPA, y: cy - ry },
        control2: { x: cx + rx, y: cy - ry * KAPPA },
        to: { x: cx + rx, y: cy },
      },
    ],
  }
}

function roundedRectProfile(x: number, y: number, w: number, h: number, rx: number, ry: number): SketchProfile {
  const clampedRx = Math.max(0, Math.min(rx, w / 2))
  const clampedRy = Math.max(0, Math.min(ry, h / 2))

  if (clampedRx <= 1e-9 && clampedRy <= 1e-9) {
    return polygonProfile([
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ])
  }

  return {
    start: { x: x + clampedRx, y },
    closed: true,
    segments: [
      { type: 'line', to: { x: x + w - clampedRx, y } },
      {
        type: 'bezier',
        control1: { x: x + w - clampedRx + clampedRx * KAPPA, y },
        control2: { x: x + w, y: y + clampedRy - clampedRy * KAPPA },
        to: { x: x + w, y: y + clampedRy },
      },
      { type: 'line', to: { x: x + w, y: y + h - clampedRy } },
      {
        type: 'bezier',
        control1: { x: x + w, y: y + h - clampedRy + clampedRy * KAPPA },
        control2: { x: x + w - clampedRx + clampedRx * KAPPA, y: y + h },
        to: { x: x + w - clampedRx, y: y + h },
      },
      { type: 'line', to: { x: x + clampedRx, y: y + h } },
      {
        type: 'bezier',
        control1: { x: x + clampedRx - clampedRx * KAPPA, y: y + h },
        control2: { x, y: y + h - clampedRy + clampedRy * KAPPA },
        to: { x, y: y + h - clampedRy },
      },
      { type: 'line', to: { x, y: y + clampedRy } },
      {
        type: 'bezier',
        control1: { x, y: y + clampedRy - clampedRy * KAPPA },
        control2: { x: x + clampedRx - clampedRx * KAPPA, y },
        to: { x: x + clampedRx, y },
      },
    ],
  }
}

function tokenizePathData(pathData: string): string[] {
  const tokens: string[] = []
  const pattern = /([AaCcHhLlMmQqSsTtVvZz])|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g
  let inArc = false
  let argument = 0
  for (let match = pattern.exec(pathData); match; match = pattern.exec(pathData)) {
    if (match[1]) {
      inArc = match[1].toUpperCase() === 'A'
      argument = 0
    } else if (inArc) {
      // An arc's two flags are single digits that may run into the next number: "a5 5 0 013 4".
      const flag = argument % 7 === 3 || argument % 7 === 4
      argument += 1
      if (flag && match[0].length > 1 && /^[01]/.test(match[0])) {
        tokens.push(match[0][0])
        pattern.lastIndex = match.index + 1
        continue
      }
    }
    tokens.push(match[0])
  }
  return tokens
}

function quadraticToBezier(current: Point, control: Point, end: Point): Extract<Segment, { type: 'bezier' }> {
  return {
    type: 'bezier',
    control1: {
      x: current.x + (2 / 3) * (control.x - current.x),
      y: current.y + (2 / 3) * (control.y - current.y),
    },
    control2: {
      x: end.x + (2 / 3) * (control.x - end.x),
      y: end.y + (2 / 3) * (control.y - end.y),
    },
    to: end,
  }
}

function pointsNear(a: Point, b: Point, epsilon = SVG_PATH_AUTO_CLOSE_EPSILON): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= epsilon
}

function vectorAngle(ux: number, uy: number, vx: number, vy: number): number {
  const dot = ux * vx + uy * vy
  const len = Math.hypot(ux, uy) * Math.hypot(vx, vy)
  if (len <= 1e-9) {
    return 0
  }
  const sign = ux * vy - uy * vx < 0 ? -1 : 1
  const value = Math.min(1, Math.max(-1, dot / len))
  return sign * Math.acos(value)
}

function svgArcToBeziers(
  start: Point,
  rx: number,
  ry: number,
  xAxisRotation: number,
  largeArc: boolean,
  sweep: boolean,
  end: Point,
): Array<Extract<Segment, { type: 'bezier' }>> {
  rx = Math.abs(rx)
  ry = Math.abs(ry)
  if (rx <= 1e-9 || ry <= 1e-9) {
    return [{
      type: 'bezier',
      control1: start,
      control2: end,
      to: end,
    }]
  }

  const phi = (xAxisRotation * Math.PI) / 180
  const cosPhi = Math.cos(phi)
  const sinPhi = Math.sin(phi)
  const dx2 = (start.x - end.x) / 2
  const dy2 = (start.y - end.y) / 2

  const x1p = cosPhi * dx2 + sinPhi * dy2
  const y1p = -sinPhi * dx2 + cosPhi * dy2
  let adjustedRx = Math.abs(rx)
  let adjustedRy = Math.abs(ry)

  const lambda = (x1p * x1p) / (adjustedRx * adjustedRx) + (y1p * y1p) / (adjustedRy * adjustedRy)
  if (lambda > 1) {
    const scale = Math.sqrt(lambda)
    adjustedRx *= scale
    adjustedRy *= scale
  }

  const numerator =
    adjustedRx * adjustedRx * adjustedRy * adjustedRy
    - adjustedRx * adjustedRx * y1p * y1p
    - adjustedRy * adjustedRy * x1p * x1p
  const denominator =
    adjustedRx * adjustedRx * y1p * y1p
    + adjustedRy * adjustedRy * x1p * x1p
  const factor = denominator <= 1e-9 ? 0 : Math.sqrt(Math.max(0, numerator / denominator)) * (largeArc === sweep ? -1 : 1)

  const cxp = factor * ((adjustedRx * y1p) / adjustedRy)
  const cyp = factor * (-(adjustedRy * x1p) / adjustedRx)

  const cx = cosPhi * cxp - sinPhi * cyp + (start.x + end.x) / 2
  const cy = sinPhi * cxp + cosPhi * cyp + (start.y + end.y) / 2

  const startAngle = vectorAngle(1, 0, (x1p - cxp) / adjustedRx, (y1p - cyp) / adjustedRy)
  let sweepAngle = vectorAngle(
    (x1p - cxp) / adjustedRx,
    (y1p - cyp) / adjustedRy,
    (-x1p - cxp) / adjustedRx,
    (-y1p - cyp) / adjustedRy,
  )

  if (!sweep && sweepAngle > 0) {
    sweepAngle -= Math.PI * 2
  } else if (sweep && sweepAngle < 0) {
    sweepAngle += Math.PI * 2
  }

  const segmentCount = Math.max(1, Math.ceil(Math.abs(sweepAngle) / (Math.PI / 2)))
  const step = sweepAngle / segmentCount
  const resultSegments: Array<Extract<Segment, { type: 'bezier' }>> = []

  for (let index = 0; index < segmentCount; index += 1) {
    const angle0 = startAngle + step * index
    const angle1 = angle0 + step
    const alpha = (4 / 3) * Math.tan((angle1 - angle0) / 4)
    const cos0 = Math.cos(angle0)
    const sin0 = Math.sin(angle0)
    const cos1 = Math.cos(angle1)
    const sin1 = Math.sin(angle1)

    const p0 = {
      x: cx + adjustedRx * cosPhi * cos0 - adjustedRy * sinPhi * sin0,
      y: cy + adjustedRx * sinPhi * cos0 + adjustedRy * cosPhi * sin0,
    }
    const p1 = {
      x: p0.x + alpha * (-adjustedRx * cosPhi * sin0 - adjustedRy * sinPhi * cos0),
      y: p0.y + alpha * (-adjustedRx * sinPhi * sin0 + adjustedRy * cosPhi * cos0),
    }
    const p3 = {
      x: cx + adjustedRx * cosPhi * cos1 - adjustedRy * sinPhi * sin1,
      y: cy + adjustedRx * sinPhi * cos1 + adjustedRy * cosPhi * sin1,
    }
    const p2 = {
      x: p3.x + alpha * (adjustedRx * cosPhi * sin1 + adjustedRy * sinPhi * cos1),
      y: p3.y + alpha * (adjustedRx * sinPhi * sin1 - adjustedRy * cosPhi * cos1),
    }

    resultSegments.push({
      type: 'bezier',
      control1: p1,
      control2: p2,
      to: p3,
    })
  }

  return resultSegments
}

function parsePathProfiles(pathData: string, closeOpenSubpaths: boolean): SketchProfile[] {
  const tokens = tokenizePathData(pathData)
  const profiles: SketchProfile[] = []
  let index = 0
  let command = ''
  let current: Point = { x: 0, y: 0 }
  let subpathStart: Point = { x: 0, y: 0 }
  let currentSegments: Segment[] = []
  let previousCubicControl: Point | null = null
  let previousQuadraticControl: Point | null = null

  const finishSubpath = () => {
    if (currentSegments.length > 0 || (profiles.length === 0 && tokens.length > 0)) {
      let closed = false
      const lastSegment = currentSegments[currentSegments.length - 1]

      if (lastSegment && pointsNear(lastSegment.to, subpathStart)) {
        closed = true
        currentSegments[currentSegments.length - 1] = {
          ...lastSegment,
          to: { ...subpathStart },
        }

        const previousPoint = currentSegments.length > 1
          ? currentSegments[currentSegments.length - 2].to
          : subpathStart
        if (lastSegment.type === 'line' && pointsNear(previousPoint, subpathStart)) {
          currentSegments.pop()
        }
      } else if (closeOpenSubpaths && currentSegments.length > 0) {
        currentSegments.push({ type: 'line', to: { ...subpathStart } })
        closed = true
      }

      profiles.push({
        start: { ...subpathStart },
        segments: [...currentSegments],
        closed,
      })
      currentSegments = []
    }
    previousCubicControl = null
    previousQuadraticControl = null
  }

  const nextNumber = () => Number.parseFloat(tokens[index++])
  const hasNumber = () => index < tokens.length && !/[A-Za-z]/.test(tokens[index])

  while (index < tokens.length) {
    if (/[A-Za-z]/.test(tokens[index])) {
      command = tokens[index++]
    }

    const absolute = command === command.toUpperCase()
    switch (command.toUpperCase()) {
      case 'M': {
        finishSubpath()
        const x = nextNumber()
        const y = nextNumber()
        current = absolute ? { x, y } : { x: current.x + x, y: current.y + y }
        subpathStart = current
        while (hasNumber()) {
          const lineX = nextNumber()
          const lineY = nextNumber()
          current = absolute ? { x: lineX, y: lineY } : { x: current.x + lineX, y: current.y + lineY }
          currentSegments.push({ type: 'line', to: { ...current } })
        }
        break
      }
      case 'L':
        while (hasNumber()) {
          const x = nextNumber()
          const y = nextNumber()
          current = absolute ? { x, y } : { x: current.x + x, y: current.y + y }
          currentSegments.push({ type: 'line', to: { ...current } })
        }
        previousCubicControl = null
        previousQuadraticControl = null
        break
      case 'H':
        while (hasNumber()) {
          const x = nextNumber()
          current = absolute ? { x, y: current.y } : { x: current.x + x, y: current.y }
          currentSegments.push({ type: 'line', to: { ...current } })
        }
        previousCubicControl = null
        previousQuadraticControl = null
        break
      case 'V':
        while (hasNumber()) {
          const y = nextNumber()
          current = absolute ? { x: current.x, y } : { x: current.x, y: current.y + y }
          currentSegments.push({ type: 'line', to: { ...current } })
        }
        previousCubicControl = null
        previousQuadraticControl = null
        break
      case 'C':
        while (hasNumber()) {
          const control1 = absolute
            ? { x: nextNumber(), y: nextNumber() }
            : { x: current.x + nextNumber(), y: current.y + nextNumber() }
          const control2 = absolute
            ? { x: nextNumber(), y: nextNumber() }
            : { x: current.x + nextNumber(), y: current.y + nextNumber() }
          const end = absolute
            ? { x: nextNumber(), y: nextNumber() }
            : { x: current.x + nextNumber(), y: current.y + nextNumber() }
          currentSegments.push({ type: 'bezier', control1, control2, to: end })
          current = end
          previousCubicControl = control2
          previousQuadraticControl = null
        }
        break
      case 'S':
        while (hasNumber()) {
          const control1 = previousCubicControl
            ? { x: current.x * 2 - previousCubicControl.x, y: current.y * 2 - previousCubicControl.y }
            : { ...current }
          const control2 = absolute
            ? { x: nextNumber(), y: nextNumber() }
            : { x: current.x + nextNumber(), y: current.y + nextNumber() }
          const end = absolute
            ? { x: nextNumber(), y: nextNumber() }
            : { x: current.x + nextNumber(), y: current.y + nextNumber() }
          currentSegments.push({ type: 'bezier', control1, control2, to: end })
          current = end
          previousCubicControl = control2
          previousQuadraticControl = null
        }
        break
      case 'Q':
        while (hasNumber()) {
          const control = absolute
            ? { x: nextNumber(), y: nextNumber() }
            : { x: current.x + nextNumber(), y: current.y + nextNumber() }
          const end = absolute
            ? { x: nextNumber(), y: nextNumber() }
            : { x: current.x + nextNumber(), y: current.y + nextNumber() }
          currentSegments.push(quadraticToBezier(current, control, end))
          current = end
          previousQuadraticControl = control
          previousCubicControl = null
        }
        break
      case 'T':
        while (hasNumber()) {
          const control: Point = previousQuadraticControl
            ? { x: current.x * 2 - previousQuadraticControl.x, y: current.y * 2 - previousQuadraticControl.y }
            : { ...current }
          const end = absolute
            ? { x: nextNumber(), y: nextNumber() }
            : { x: current.x + nextNumber(), y: current.y + nextNumber() }
          currentSegments.push(quadraticToBezier(current, control, end))
          current = end
          previousQuadraticControl = control
          previousCubicControl = null
        }
        break
      case 'A':
        while (hasNumber()) {
          const rx = nextNumber()
          const ry = nextNumber()
          const rotation = nextNumber()
          const largeArc = nextNumber() !== 0
          const sweep = nextNumber() !== 0
          const end = absolute
            ? { x: nextNumber(), y: nextNumber() }
            : { x: current.x + nextNumber(), y: current.y + nextNumber() }
          currentSegments.push(...svgArcToBeziers(current, rx, ry, rotation, largeArc, sweep, end))
          current = end
          previousQuadraticControl = null
          previousCubicControl = null
        }
        break
      case 'Z':
        if (current.x !== subpathStart.x || current.y !== subpathStart.y) {
          currentSegments.push({ type: 'line', to: { ...subpathStart } })
        }
        current = subpathStart
        if (profiles.length === 0 || currentSegments.length > 0) {
          profiles.push({
            start: { ...subpathStart },
            segments: [...currentSegments],
            closed: true,
          })
          currentSegments = []
        } else {
          profiles[profiles.length - 1].closed = true
        }
        previousCubicControl = null
        previousQuadraticControl = null
        break
      default:
        index = tokens.length
        break
    }
  }

  finishSubpath()
  return profiles
}

function convertProfileFromSvgUserUnits(profile: SketchProfile, units: SvgUnitContext): SketchProfile {
  return {
    ...profile,
    start: {
      x: convertSvgUserValue(profile.start.x, units),
      y: convertSvgUserValue(profile.start.y, units),
    },
    segments: profile.segments.map((segment) => {
      if (segment.type === 'arc') {
        return {
          ...segment,
          to: {
            x: convertSvgUserValue(segment.to.x, units),
            y: convertSvgUserValue(segment.to.y, units),
          },
          center: {
            x: convertSvgUserValue(segment.center.x, units),
            y: convertSvgUserValue(segment.center.y, units),
          },
        }
      }

      if (segment.type === 'bezier') {
        return {
          ...segment,
          to: {
            x: convertSvgUserValue(segment.to.x, units),
            y: convertSvgUserValue(segment.to.y, units),
          },
          control1: {
            x: convertSvgUserValue(segment.control1.x, units),
            y: convertSvgUserValue(segment.control1.y, units),
          },
          control2: {
            x: convertSvgUserValue(segment.control2.x, units),
            y: convertSvgUserValue(segment.control2.y, units),
          },
        }
      }

      return {
        ...segment,
        to: {
          x: convertSvgUserValue(segment.to.x, units),
          y: convertSvgUserValue(segment.to.y, units),
        },
      }
    }),
  }
}

function parsePointsAttribute(value: string | null | undefined, units: SvgUnitContext): Point[] {
  if (!value) {
    return []
  }
  const numbers = value
    .trim()
    .split(/[\s,]+/)
    .map((entry) => Number.parseFloat(entry))
    .filter((entry) => Number.isFinite(entry))

  const points: Point[] = []
  for (let index = 0; index < numbers.length - 1; index += 2) {
    points.push({
      x: convertSvgUserValue(numbers[index], units),
      y: convertSvgUserValue(numbers[index + 1], units),
    })
  }
  return points
}

function shapeName(element: Element, fallback: string): string {
  return element.getAttribute('id') || element.getAttribute('inkscape:label') || fallback
}

function parseElementProfiles(
  element: Element,
  units: SvgUnitContext,
  matrix: AffineMatrix2D,
  presentation: SvgPresentationContext,
): Array<{ name: string; profile: SketchProfile }> {
  const tagName = element.tagName.toLowerCase()
  const profiles: Array<{ name: string; profile: SketchProfile }> = []
  const name = shapeName(element, tagName)
  const closeOpenSubpaths = hasVisiblePaint(presentation.fill, presentation.opacity, presentation.fillOpacity)

  if (tagName === 'rect') {
    const x = parseSvgLength(element.getAttribute('x'), units)
    const y = parseSvgLength(element.getAttribute('y'), units)
    const w = parseSvgLength(element.getAttribute('width'), units)
    const h = parseSvgLength(element.getAttribute('height'), units)
    const rxValue = element.getAttribute('rx')
    const ryValue = element.getAttribute('ry')
    const rawRx = rxValue ? parseSvgLength(rxValue, units) : null
    const rawRy = ryValue ? parseSvgLength(ryValue, units) : null
    const rx = rawRx ?? rawRy ?? 0
    const ry = rawRy ?? rawRx ?? 0
    if (w > 0 && h > 0) {
      profiles.push({ name, profile: transformProfile(roundedRectProfile(x, y, w, h, rx, ry), matrix) })
    }
    return profiles
  }

  if (tagName === 'circle') {
    const cx = parseSvgLength(element.getAttribute('cx'), units)
    const cy = parseSvgLength(element.getAttribute('cy'), units)
    const r = parseSvgLength(element.getAttribute('r'), units)
    if (r > 0) {
      // A circle squashed or slanted by a transform is an ellipse.
      const scaleX = Math.hypot(matrix.a, matrix.b)
      const scaleY = Math.hypot(matrix.c, matrix.d)
      const stays = Math.abs(scaleX - scaleY) <= 1e-6 * scaleX && Math.abs(matrix.a * matrix.c + matrix.b * matrix.d) <= 1e-6 * scaleX * scaleX
      const profile = transformProfile(stays ? circleProfile(cx, cy, r) : ellipseProfile(cx, cy, r, r), matrix)
      profiles.push({ name, profile })
    }
    return profiles
  }

  if (tagName === 'ellipse') {
    const cx = parseSvgLength(element.getAttribute('cx'), units)
    const cy = parseSvgLength(element.getAttribute('cy'), units)
    const rx = parseSvgLength(element.getAttribute('rx'), units)
    const ry = parseSvgLength(element.getAttribute('ry'), units)
    if (rx > 0 && ry > 0) {
      profiles.push({ name, profile: transformProfile(ellipseProfile(cx, cy, rx, ry), matrix) })
    }
    return profiles
  }

  if (tagName === 'line') {
    const x1 = parseSvgLength(element.getAttribute('x1'), units)
    const y1 = parseSvgLength(element.getAttribute('y1'), units)
    const x2 = parseSvgLength(element.getAttribute('x2'), units)
    const y2 = parseSvgLength(element.getAttribute('y2'), units)
    profiles.push({ name, profile: transformProfile(lineProfile({ x: x1, y: y1 }, { x: x2, y: y2 }), matrix) })
    return profiles
  }

  if (tagName === 'polygon' || tagName === 'polyline') {
    const points = parsePointsAttribute(element.getAttribute('points'), units)
    const profile = polylineProfile(points, tagName === 'polygon' || closeOpenSubpaths)
    if (profile) {
      profiles.push({ name, profile: transformProfile(profile, matrix) })
    }
    return profiles
  }

  if (tagName === 'path') {
    const pathData = element.getAttribute('d') ?? ''
    const pathProfiles = parsePathProfiles(pathData, closeOpenSubpaths)
    pathProfiles.forEach((profile, index) => {
      profiles.push({
        name: pathProfiles.length > 1 ? `${name} ${index + 1}` : name,
        profile: transformProfile(convertProfileFromSvgUserUnits(profile, units), matrix),
      })
    })
    return profiles
  }

  // Text is not turned into outlines yet (it comes with the text tool); convert text to paths before saving the SVG.

  return profiles
}

function parseSvgDocument(text: string): Document {
  const parser = new DOMParser()
  const document = parser.parseFromString(text, 'image/svg+xml')
  const parserError = document.querySelector('parsererror')
  if (parserError) {
    throw new Error('Failed to parse SVG file.')
  }
  if (document.documentElement.tagName.toLowerCase() !== 'svg') {
    throw new Error('File is not a valid SVG document.')
  }
  inlineStyleSheets(document)
  return document
}

/** Copy the rules of <style> sheets (how Illustrator saves colours) onto the elements they match. */
function inlineStyleSheets(document: Document) {
  const css = Array.from(document.querySelectorAll('style'))
    .map((sheet) => sheet.textContent ?? '')
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/<!\[CDATA\[|\]\]>|<!--|-->/g, '')
  const rules: Array<{ selector: string; body: string; weight: number }> = []
  // Split on brackets, not matched as one pattern: that takes minutes on a long sheet with no brackets.
  for (const block of css.split('}').slice(0, -1)) {
    const parts = block.split('{')
    if (parts.length < 2) continue
    const body = parts[parts.length - 1]
    for (const selector of parts[parts.length - 2].split(',').map((entry) => entry.trim())) {
      if (!selector || selector.startsWith('@')) continue
      const count = (pattern: RegExp) => (selector.match(pattern) ?? []).length
      rules.push({ selector, body, weight: count(/#/g) * 10000 + count(/[.[:]/g) * 100 + count(/(^|[\s>+~])[a-zA-Z]/g) })
    }
  }
  if (rules.length === 0) return
  // Later entries win when a style is read, so weaker rules go first and the element's own style last.
  rules.sort((a, b) => a.weight - b.weight)
  const styles = new Map<Element, string[]>()
  for (const rule of rules) {
    let matched: Element[]
    try {
      matched = Array.from(document.querySelectorAll(rule.selector))
    } catch {
      continue
    }
    for (const element of matched) styles.set(element, [...(styles.get(element) ?? []), rule.body])
  }
  for (const [element, bodies] of styles) {
    element.setAttribute('style', [...bodies, element.getAttribute('style') ?? ''].join(';'))
  }
}

function appendUniqueWarning(warnings: string[], message: string) {
  if (!warnings.includes(message)) {
    warnings.push(message)
  }
}

function inspectSvgContent(document: Document, warnings: string[]) {
  const has = (tag: string) => document.querySelector(tag) !== null
  if (has('text')) appendUniqueWarning(warnings, 'Text skipped: convert it to paths first.')
  if (has('image')) appendUniqueWarning(warnings, 'Pictures skipped.')
  if (has('clipPath') || has('mask')) appendUniqueWarning(warnings, 'Clipping and masks ignored.')
}

/** How big one drawing unit is. Without real units in the file, 96 px make an inch, as in a browser. */
function inspectSvgRoot(document: Document): ImportInspection {
  const root = document.documentElement
  const warnings: string[] = []
  const width = parseRootLength(root.getAttribute('width'))
  const height = parseRootLength(root.getAttribute('height'))
  const viewBox = (root.getAttribute('viewBox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .map((entry) => Number.parseFloat(entry))
    .filter((entry) => Number.isFinite(entry))
  inspectSvgContent(document, warnings)

  const boxWidth = viewBox.length === 4 ? viewBox[2] : 0
  const boxHeight = viewBox.length === 4 ? viewBox[3] : 0
  const scales: Array<{ units: ImportContext['targetUnits']; scale: number; real: boolean }> = []
  if (width && boxWidth > 1e-9) scales.push({ units: width.units, scale: width.value / boxWidth, real: width.real })
  if (height && boxHeight > 1e-9) scales.push({ units: height.units, scale: height.value / boxHeight, real: height.real })
  // A drawing that doesn't fill its page is fitted inside it, never stretched.
  const inMm = (entry: { units: ImportContext['targetUnits']; scale: number }) => convertLength(entry.scale, entry.units, 'mm')
  const fitted = scales.sort((a, b) => inMm(a) - inMm(b))[0]
  const real = fitted ? fitted.real : Boolean(width?.real || height?.real)
  return {
    detectedUnits: fitted ? fitted.units : 'inch',
    sourceUnitScale: fitted ? fitted.scale : 1 / PX_PER_INCH,
    unitsReliable: real,
    summary: real ? 'Size read from the file.' : 'No real units; 96 px to the inch.',
    warnings,
    layers: [],
  }
}

export function inspectSvgString(text: string): ImportInspection {
  const document = parseSvgDocument(text)
  return inspectSvgRoot(document)
}

const MOST_ELEMENTS = 200_000

export function importSvgString(text: string, context: ImportContext): ImportParseResult {
  const document = parseSvgDocument(text)
  const inspection = inspectSvgRoot(document)
  const units: SvgUnitContext = {
    sourceUnits: context.sourceUnits ?? inspection.detectedUnits ?? context.targetUnits,
    targetUnits: context.targetUnits,
    userUnitScale: context.sourceUnitScale ?? inspection.sourceUnitScale,
  }

  const warnings: string[] = []
  const shapes: ImportedShape[] = []
  const rootPresentation: SvgPresentationContext = {
    fill: 'black',
    stroke: null,
    fontSize: convertSvgUserValue(16, units),
    fontFamily: null,
    fontWeight: null,
    fontStyle: null,
    textAnchor: 'start',
    opacity: 1,
    fillOpacity: 1,
    strokeOpacity: 1,
  }

  const hidden: ImportedShape[] = []

  let visited = 0
  const visit = (
    element: Element,
    inheritedMatrix: AffineMatrix2D,
    inheritedPresentation: SvgPresentationContext,
    inheritedVisible: boolean,
    cloneDepth: number,
  ) => {
    // <use> can repeat <use>: a tiny file can ask for billions of shapes.
    if (++visited > MOST_ELEMENTS) throw new Error('The drawing has too many shapes.')
    const tagName = element.tagName.toLowerCase()
    if (SVG_SILENT_TAGS.has(tagName) || presentationValue(element, 'display')?.toLowerCase() === 'none') {
      return
    }
    const visibility = presentationValue(element, 'visibility')?.toLowerCase()
    const visible = visibility ? visibility === 'visible' : inheritedVisible
    const nextMatrix = multiplyMatrix(inheritedMatrix, parseTransform(element.getAttribute('transform'), units))
    const nextPresentation = resolvePresentationContext(element, inheritedPresentation, units)

    if (SVG_GROUP_TAGS.has(tagName)) {
      for (const child of Array.from(element.children)) {
        visit(child, nextMatrix, nextPresentation, visible, cloneDepth)
      }
      return
    }

    if (tagName === 'use') {
      const id = (element.getAttribute('href') ?? element.getAttribute('xlink:href') ?? '').replace(/^#/, '')
      const target = id ? byId.get(id) : undefined
      if (!target || cloneDepth >= 8) return
      const moved = multiplyMatrix(nextMatrix, {
        ...identityMatrix(),
        e: parseSvgLength(element.getAttribute('x'), units),
        f: parseSvgLength(element.getAttribute('y'), units),
      })
      if (target.tagName.toLowerCase() !== 'symbol') {
        visit(target, moved, nextPresentation, visible, cloneDepth + 1)
        return
      }
      const inner = multiplyMatrix(moved, symbolMatrix(target, element, units))
      const symbolPresentation = resolvePresentationContext(target, nextPresentation, units)
      for (const child of Array.from(target.children)) visit(child, inner, symbolPresentation, visible, cloneDepth + 1)
      return
    }

    for (const entry of parseElementProfiles(element, units, nextMatrix, nextPresentation)) {
      if (isProfileDegenerate(entry.profile)) {
        continue
      }

      const hasFill = hasVisiblePaint(nextPresentation.fill, nextPresentation.opacity, nextPresentation.fillOpacity)
      const hasStroke = hasVisiblePaint(nextPresentation.stroke, nextPresentation.opacity, nextPresentation.strokeOpacity)
      // Unpainted shapes (icon sets carry an invisible square around the artwork) are left out.
      const list = visible && (hasFill || hasStroke) ? shapes : hidden
      list.push({ name: entry.name, sourceType: 'svg', layerName: null, profile: entry.profile, hasFill, hasStroke })
    }
  }

  const byId = new Map<string, Element>()
  for (const element of Array.from(document.querySelectorAll('[id]'))) byId.set(element.getAttribute('id') ?? '', element)

  visit(document.documentElement, identityMatrix(), rootPresentation, true, 0)
  // A file where nothing is painted is a bare drawing: keep all of it.
  return { shapes: shapes.length > 0 ? shapes : hidden, warnings }
}

/** How a <symbol> with its own viewBox is fitted into the <use> that shows it. */
function symbolMatrix(symbol: Element, use: Element, units: SvgUnitContext): AffineMatrix2D {
  const box = (symbol.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number)
  const width = parseSvgLength(use.getAttribute('width'), units)
  const height = parseSvgLength(use.getAttribute('height'), units)
  if (box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0 || width <= 0 || height <= 0) return identityMatrix()
  const [x, y, w, h] = box.map((value) => convertSvgUserValue(value, units))
  const scale = Math.min(width / w, height / h)
  return { a: scale, b: 0, c: 0, d: scale, e: (width - w * scale) / 2 - x * scale, f: (height - h * scale) / 2 - y * scale }
}
