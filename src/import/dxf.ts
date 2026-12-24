/**
 * Copyright 2026 Franja (Frank) Povazanj
 * Modified for BilldCAM, 2026: imports point at BilldCAM's profile shim; Y stays up; splines
 * and ellipses become Bézier curves; mirrored entities, stretched circles and block arrays.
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

import { circleProfile, convertLength, segmentEndPoint, type Point, type Segment, type SketchProfile } from './profile'
import { applyMatrixToPoint, ellipticalArc, isProfileDegenerate, multiplyMatrix, transformProfile, type AffineMatrix2D } from './normalize'
import { splineBeziers } from './spline'
import type { ImportContext, ImportedShape, ImportInspection, ImportParseResult } from './types'

interface DxfPair {
  code: number
  value: string
}

interface DxfEntity {
  type: string
  pairs: DxfPair[]
  children?: DxfEntity[]
}

interface DxfBlock {
  name: string
  base: Point
  entities: DxfEntity[]
}

const IGNORED_INSERT_LAYERS = new Set(['ASHADE', 'HATCH'])
const IGNORED_INSERT_BLOCKS = new Set(['AME_NIL', 'AME_SOL', 'AVE_RENDER'])
const SUPPORTED_INSERT_GEOMETRY = new Set(['LINE', 'ARC', 'CIRCLE', 'LWPOLYLINE', 'POLYLINE', 'SPLINE', 'ELLIPSE', 'INSERT'])
/** mm: how closely Bézier curves follow a spline. */
const SPLINE_FIT = 0.001
const MOST_ENTITIES = 200_000
const TOO_MANY = 'The drawing has too many shapes.'

function parsePairs(text: string): DxfPair[] {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  const pairs: DxfPair[] = []

  for (let index = 0; index < lines.length - 1; index += 2) {
    const code = Number.parseInt(lines[index].trim(), 10)
    if (!Number.isFinite(code)) {
      continue
    }
    pairs.push({
      code,
      value: lines[index + 1].trim(),
    })
  }

  return pairs
}

function dxfUnitsFromInsUnits(code: number | null): { units: ImportContext['targetUnits']; scale: number } | null {
  if (code === 1) {
    return { units: 'inch', scale: 1 }
  }
  if (code === 2) {
    return { units: 'inch', scale: 12 }
  }
  if (code === 3) {
    return { units: 'inch', scale: 63360 }
  }
  if (code === 4) {
    return { units: 'mm', scale: 1 }
  }
  if (code === 5) {
    return { units: 'mm', scale: 10 }
  }
  if (code === 6) {
    return { units: 'mm', scale: 1000 }
  }
  return null
}

function parseDxfSourceUnits(pairs: DxfPair[]): { units: ImportContext['targetUnits']; scale: number; rawCode: number | null } | null {
  for (let index = 0; index < pairs.length - 2; index += 1) {
    if (pairs[index].code === 9 && pairs[index].value === '$INSUNITS') {
      const unitCode = pairs.slice(index + 1).find((pair) => pair.code === 70)
      const rawCode = unitCode ? Number.parseInt(unitCode.value, 10) : null
      const parsed = dxfUnitsFromInsUnits(rawCode)
      return parsed ? { ...parsed, rawCode } : null
    }
  }
  return null
}

function extractEntities(pairs: DxfPair[]): DxfEntity[] {
  const entities: DxfEntity[] = []
  let inEntitiesSection = false
  let current: DxfEntity | null = null
  let activeChild: DxfEntity | null = null

  for (let index = 0; index < pairs.length; index += 1) {
    const pair = pairs[index]
    if (pair.code === 0 && pair.value === 'SECTION') {
      if (activeChild && current?.children) {
        current.children.push(activeChild)
      }
      if (current) {
        entities.push(current)
      }
      inEntitiesSection = pairs[index + 1]?.code === 2 && pairs[index + 1]?.value === 'ENTITIES'
      current = null
      activeChild = null
      continue
    }
    if (pair.code === 0 && pair.value === 'ENDSEC') {
      if (activeChild && current?.children) {
        current.children.push(activeChild)
      }
      if (current) {
        entities.push(current)
      }
      current = null
      activeChild = null
      inEntitiesSection = false
      continue
    }
    if (!inEntitiesSection) {
      continue
    }

    if (pair.code === 0) {
      if (current?.type === 'POLYLINE' && pair.value === 'VERTEX') {
        if (activeChild && current.children) {
          current.children.push(activeChild)
        }
        activeChild = { type: 'VERTEX', pairs: [] }
        continue
      }

      if (current?.type === 'POLYLINE' && pair.value === 'SEQEND') {
        if (activeChild && current.children) {
          current.children.push(activeChild)
        }
        activeChild = null
        entities.push(current)
        current = null
        continue
      }

      if (activeChild && current?.children) {
        current.children.push(activeChild)
        activeChild = null
      }

      if (current) {
        entities.push(current)
      }
      current = { type: pair.value, pairs: [], children: pair.value === 'POLYLINE' ? [] : undefined }
      continue
    }

    if (activeChild) {
      activeChild.pairs.push(pair)
    } else {
      current?.pairs.push(pair)
    }
  }

  if (activeChild && current?.children) {
    current.children.push(activeChild)
  }
  if (current) {
    entities.push(current)
  }

  return entities
}

function extractBlocks(pairs: DxfPair[]): Map<string, DxfBlock> {
  const blocks = new Map<string, DxfBlock>()
  let inBlocksSection = false
  let currentBlock: DxfBlock | null = null
  let currentEntity: DxfEntity | null = null
  let activeChild: DxfEntity | null = null

  function flushChild() {
    if (activeChild && currentEntity?.children) {
      currentEntity.children.push(activeChild)
    }
    activeChild = null
  }

  function flushEntity() {
    flushChild()
    if (currentEntity && currentBlock) {
      currentBlock.entities.push(currentEntity)
    }
    currentEntity = null
  }

  function flushBlock() {
    flushEntity()
    if (currentBlock?.name) {
      blocks.set(currentBlock.name, currentBlock)
    }
    currentBlock = null
  }

  for (let index = 0; index < pairs.length; index += 1) {
    const pair = pairs[index]
    if (pair.code === 0 && pair.value === 'SECTION') {
      flushBlock()
      inBlocksSection = pairs[index + 1]?.code === 2 && pairs[index + 1]?.value === 'BLOCKS'
      continue
    }

    if (!inBlocksSection) {
      continue
    }

    if (pair.code === 0 && pair.value === 'ENDSEC') {
      flushBlock()
      inBlocksSection = false
      continue
    }

    if (pair.code === 0 && pair.value === 'BLOCK') {
      flushBlock()
      currentBlock = { name: '', base: { x: 0, y: 0 }, entities: [] }
      continue
    }

    if (pair.code === 0 && pair.value === 'ENDBLK') {
      flushBlock()
      continue
    }

    if (currentBlock && !currentEntity) {
      if (pair.code === 2 || pair.code === 3) {
        if (!currentBlock.name) {
          currentBlock.name = pair.value
        }
      } else if (pair.code === 10) {
        currentBlock.base.x = Number.parseFloat(pair.value) || 0
      } else if (pair.code === 20) {
        currentBlock.base.y = Number.parseFloat(pair.value) || 0
      } else if (pair.code === 0) {
        currentEntity = { type: pair.value, pairs: [], children: pair.value === 'POLYLINE' ? [] : undefined }
      }
      continue
    }

    if (!currentBlock) {
      continue
    }

    if (pair.code === 0) {
      if (currentEntity?.type === 'POLYLINE' && pair.value === 'VERTEX') {
        flushChild()
        activeChild = { type: 'VERTEX', pairs: [] }
        continue
      }

      if (currentEntity?.type === 'POLYLINE' && pair.value === 'SEQEND') {
        flushEntity()
        continue
      }

      flushEntity()
      currentEntity = { type: pair.value, pairs: [], children: pair.value === 'POLYLINE' ? [] : undefined }
      continue
    }

    if (activeChild) {
      activeChild.pairs.push(pair)
    } else {
      currentEntity?.pairs.push(pair)
    }
  }

  flushBlock()
  return blocks
}

function pairNumber(entity: DxfEntity, code: number, fallback = 0): number {
  const pair = entity.pairs.find((entry) => entry.code === code)
  if (!pair) {
    return fallback
  }
  const parsed = Number.parseFloat(pair.value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function pairString(entity: DxfEntity, code: number): string | null {
  return entity.pairs.find((entry) => entry.code === code)?.value ?? null
}

function rotationMatrix(angleDegrees: number): AffineMatrix2D {
  const angle = (angleDegrees * Math.PI) / 180
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  return { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 }
}

function translationMatrix(x: number, y: number): AffineMatrix2D {
  return { a: 1, b: 0, c: 0, d: 1, e: x, f: y }
}

function scaleMatrix(x: number, y: number): AffineMatrix2D {
  return { a: x, b: 0, c: 0, d: y, e: 0, f: 0 }
}

function isModelSpaceEntity(entity: DxfEntity): boolean {
  const paperSpaceFlag = Math.round(pairNumber(entity, 67, 0))
  if (paperSpaceFlag === 1) {
    return false
  }

  const layoutName = pairString(entity, 410)
  if (layoutName && layoutName.trim().toLowerCase() !== 'model') {
    return false
  }

  return true
}

function shouldExpandInsert(entity: DxfEntity, block: DxfBlock): boolean {
  const layerName = pairString(entity, 8) ?? ''
  if (layerName.startsWith('AME_') || IGNORED_INSERT_LAYERS.has(layerName)) {
    return false
  }

  if (block.name === '$MODEL_SPACE' || block.name === '$PAPER_SPACE') {
    return false
  }

  if (block.name.startsWith('_')) {
    return false
  }

  if (IGNORED_INSERT_BLOCKS.has(block.name)) {
    return false
  }

  const hasSupportedGeometry = block.entities.some((entry) => SUPPORTED_INSERT_GEOMETRY.has(entry.type))
  if (!hasSupportedGeometry) {
    return false
  }

  return true
}

function lineProfile(start: Point, end: Point): SketchProfile {
  return {
    start,
    segments: [{ type: 'line', to: end }],
    closed: false,
  }
}

function lineStripProfile(points: Point[], closed: boolean): SketchProfile | null {
  if (points.length < 2) {
    return null
  }

  const segments = []
  for (let index = 1; index < points.length; index += 1) {
    segments.push({ type: 'line' as const, to: points[index] })
  }

  if (closed) {
    segments.push({ type: 'line' as const, to: points[0] })
  }

  return {
    start: points[0],
    segments,
    closed,
  }
}

function profileEnd(profile: SketchProfile): Point {
  return profile.segments[profile.segments.length - 1]?.to ?? profile.start
}

function pointsNear(a: Point, b: Point, tolerance: number): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= tolerance
}

function translatePoint(point: Point, dx: number, dy: number): Point {
  return { x: point.x + dx, y: point.y + dy }
}

function translateProfile(profile: SketchProfile, dx: number, dy: number): SketchProfile {
  return {
    ...profile,
    start: translatePoint(profile.start, dx, dy),
    segments: profile.segments.map((segment) => {
      if (segment.type === 'arc') {
        return {
          ...segment,
          to: translatePoint(segment.to, dx, dy),
          center: translatePoint(segment.center, dx, dy),
        }
      }
      if (segment.type === 'bezier') {
        return {
          ...segment,
          to: translatePoint(segment.to, dx, dy),
          control1: translatePoint(segment.control1, dx, dy),
          control2: translatePoint(segment.control2, dx, dy),
        }
      }
      if (segment.type === 'circle') {
        return {
          ...segment,
          center: translatePoint(segment.center, dx, dy),
        }
      }
      return {
        ...segment,
        to: translatePoint(segment.to, dx, dy),
      }
    }),
  }
}

function reverseProfile(profile: SketchProfile): SketchProfile {
  if (profile.segments.length === 1 && profile.segments[0].type === 'circle') {
    return { ...profile }
  }

  const reversedSegments = []
  let previous = profile.start
  const vertices = [profile.start, ...profile.segments.map((segment) => segmentEndPoint(segment, profile.start))]

  for (let index = profile.segments.length - 1; index >= 0; index -= 1) {
    const segment = profile.segments[index]
    previous = vertices[index]

    if (segment.type === 'arc') {
      reversedSegments.push({
        type: 'arc' as const,
        to: previous,
        center: segment.center,
        clockwise: !segment.clockwise,
      })
      continue
    }

    if (segment.type === 'bezier') {
      reversedSegments.push({
        type: 'bezier' as const,
        to: previous,
        control1: segment.control2,
        control2: segment.control1,
      })
      continue
    }

    reversedSegments.push({
      type: 'line' as const,
      to: previous,
    })
  }

  return {
    start: profileEnd(profile),
    segments: reversedSegments,
    closed: profile.closed,
  }
}

function mergeOpenProfiles(left: SketchProfile, right: SketchProfile): SketchProfile {
  const leftEnd = profileEnd(left)
  const dx = leftEnd.x - right.start.x
  const dy = leftEnd.y - right.start.y
  const shiftedRight = Math.abs(dx) <= 1e-12 && Math.abs(dy) <= 1e-12 ? right : translateProfile(right, dx, dy)

  return {
    start: left.start,
    segments: [...left.segments, ...shiftedRight.segments],
    closed: false,
  }
}

function snapProfileClosed(profile: SketchProfile): SketchProfile {
  if (profile.segments.length === 0) {
    return profile
  }

  const segments = [...profile.segments]
  const last = segments[segments.length - 1]
  if (last.type === 'arc') {
    segments[segments.length - 1] = { ...last, to: profile.start }
  } else if (last.type === 'bezier') {
    segments[segments.length - 1] = { ...last, to: profile.start }
  } else {
    segments[segments.length - 1] = { ...last, to: profile.start }
  }

  return {
    start: profile.start,
    segments,
    closed: true,
  }
}

function defaultJoinTolerance(targetUnits: ImportContext['targetUnits']): number {
  return targetUnits === 'inch' ? 0.02 : 0.5
}

function pointSignature(point: Point): string {
  return `${point.x.toFixed(6)},${point.y.toFixed(6)}`
}

function segmentSignature(start: Point, segment: SketchProfile['segments'][number]): string {
  if (segment.type === 'arc') {
    return `A:${pointSignature(start)}:${pointSignature(segment.to)}:${pointSignature(segment.center)}:${segment.clockwise ? '1' : '0'}`
  }
  if (segment.type === 'circle') {
    return `O:${pointSignature(segment.center)}:${pointSignature(start)}`
  }
  if (segment.type === 'bezier') {
    return `B:${pointSignature(start)}:${pointSignature(segment.control1)}:${pointSignature(segment.control2)}:${pointSignature(segment.to)}`
  }
  return `L:${pointSignature(start)}:${pointSignature(segment.to)}`
}

function profileSignature(profile: SketchProfile): string {
  const parts: string[] = [`${profile.closed ? 'C' : 'O'}:${pointSignature(profile.start)}`]
  let current = profile.start
  for (const segment of profile.segments) {
    parts.push(segmentSignature(current, segment))
    current = segment.to
  }
  return parts.join('|')
}

function canonicalProfileSignature(profile: SketchProfile): string {
  const forward = profileSignature(profile)
  if (profile.closed) {
    return forward
  }
  const reversed = profileSignature(reverseProfile(profile))
  return forward < reversed ? forward : reversed
}

function dedupeIdenticalShapes(shapes: ImportedShape[]): ImportedShape[] {
  const seen = new Set<string>()
  const deduped: ImportedShape[] = []

  for (const shape of shapes) {
    const key = `${shape.layerName ?? ''}::${canonicalProfileSignature(shape.profile)}`
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    deduped.push(shape)
  }

  return deduped
}

interface OpenProfileMergeCandidate {
  candidateIndex: number
  distance: number
  merge: (current: ImportedShape, candidate: ImportedShape) => ImportedShape
}

function bestOpenProfileMergeCandidate(
  current: ImportedShape,
  shapes: ImportedShape[],
  consumed: Set<number>,
  tolerance: number,
  allowCrossLayerJoins: boolean,
): OpenProfileMergeCandidate | null {
  let best: OpenProfileMergeCandidate | null = null

  const currentStart = current.profile.start
  const currentEnd = profileEnd(current.profile)

  for (let candidateIndex = 0; candidateIndex < shapes.length; candidateIndex += 1) {
    if (consumed.has(candidateIndex)) {
      continue
    }

    const candidate = shapes[candidateIndex]
    if (candidate.profile.closed) {
      continue
    }
    if (!allowCrossLayerJoins && (candidate.layerName ?? '') !== (current.layerName ?? '')) {
      continue
    }

    const candidateStart = candidate.profile.start
    const candidateEnd = profileEnd(candidate.profile)

    const options: OpenProfileMergeCandidate[] = [
      {
        candidateIndex,
        distance: Math.hypot(currentEnd.x - candidateStart.x, currentEnd.y - candidateStart.y),
        merge: (active, next) => ({ ...active, profile: mergeOpenProfiles(active.profile, next.profile) }),
      },
      {
        candidateIndex,
        distance: Math.hypot(currentEnd.x - candidateEnd.x, currentEnd.y - candidateEnd.y),
        merge: (active, next) => ({ ...active, profile: mergeOpenProfiles(active.profile, reverseProfile(next.profile)) }),
      },
      {
        candidateIndex,
        distance: Math.hypot(currentStart.x - candidateEnd.x, currentStart.y - candidateEnd.y),
        merge: (active, next) => ({ ...active, profile: mergeOpenProfiles(next.profile, active.profile) }),
      },
      {
        candidateIndex,
        distance: Math.hypot(currentStart.x - candidateStart.x, currentStart.y - candidateStart.y),
        merge: (active, next) => ({ ...active, profile: mergeOpenProfiles(reverseProfile(next.profile), active.profile) }),
      },
    ]

    for (const option of options) {
      if (option.distance > tolerance) {
        continue
      }
      if (!best || option.distance < best.distance) {
        best = option
      }
    }
  }

  return best
}

function stitchShapes(shapes: ImportedShape[], tolerance: number, allowCrossLayerJoins: boolean): ImportedShape[] {
  const consumed = new Set<number>()
  const stitched: ImportedShape[] = []

  for (let index = 0; index < shapes.length; index += 1) {
    if (consumed.has(index)) {
      continue
    }

    let current = shapes[index]
    consumed.add(index)

    if (current.profile.closed) {
      stitched.push(current)
      continue
    }

    let changed = true
    while (changed) {
      const nextMerge = bestOpenProfileMergeCandidate(current, shapes, consumed, tolerance, allowCrossLayerJoins)
      if (!nextMerge) {
        changed = false
        continue
      }

      current = nextMerge.merge(current, shapes[nextMerge.candidateIndex])
      consumed.add(nextMerge.candidateIndex)
    }

    if (!current.profile.closed && pointsNear(current.profile.start, profileEnd(current.profile), tolerance)) {
      current = { ...current, profile: snapProfileClosed(current.profile) }
    }

    stitched.push(current)
  }

  return stitched
}

function buildBulgeSourceSegment(start: Point, end: Point, bulge: number) {
  if (Math.abs(bulge) <= 1e-9) {
    return { type: 'line' as const, to: end }
  }

  const dx = end.x - start.x
  const dy = end.y - start.y
  const chord = Math.hypot(dx, dy)
  if (chord <= 1e-9) {
    return { type: 'line' as const, to: end }
  }

  const offset = (chord * (1 - bulge * bulge)) / (4 * bulge)
  const midpoint = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }
  const leftNormal = { x: -dy / chord, y: dx / chord }
  const center = {
    x: midpoint.x + leftNormal.x * offset,
    y: midpoint.y + leftNormal.y * offset,
  }

  return {
    type: 'arc' as const,
    to: end,
    center,
    clockwise: bulge < 0,
  }
}

function bulgeSegment(start: Point, end: Point, bulge: number) {
  return buildBulgeSourceSegment(start, end, bulge)
}

function repeatedPoints(entity: DxfEntity, xCode: number, yCode: number): Point[] {
  const points: Point[] = []

  for (let index = 0; index < entity.pairs.length; index += 1) {
    const pair = entity.pairs[index]
    if (pair.code !== xCode) {
      continue
    }

    const x = Number.parseFloat(pair.value)
    const yPair = entity.pairs.slice(index + 1).find((entry) => entry.code === yCode)
    const y = yPair ? Number.parseFloat(yPair.value) : 0
    if (Number.isFinite(x) && Number.isFinite(y)) {
      points.push({ x, y })
    }
  }

  return points
}

function repeatedNumbers(entity: DxfEntity, code: number): number[] {
  return entity.pairs
    .filter((pair) => pair.code === code)
    .map((pair) => Number.parseFloat(pair.value))
    .filter((value) => Number.isFinite(value))
}

function lwPolylineProfile(entity: DxfEntity): SketchProfile | null {
  const vertices: Array<{ point: Point; bulge: number }> = []
  const flags = Math.round(pairNumber(entity, 70, 0))
  let currentBulge = 0

  for (let index = 0; index < entity.pairs.length; index += 1) {
    const pair = entity.pairs[index]
    if (pair.code === 10) {
      const x = Number.parseFloat(pair.value)
      const yPair = entity.pairs.slice(index + 1).find((entry) => entry.code === 20)
      const y = yPair ? Number.parseFloat(yPair.value) : 0
      vertices.push({
        point: { x, y },
        bulge: currentBulge,
      })
      currentBulge = 0
      continue
    }
    if (pair.code === 42 && vertices.length > 0) {
      vertices[vertices.length - 1].bulge = Number.parseFloat(pair.value) || 0
    }
  }

  if (vertices.length < 2) {
    return null
  }

  const closed = (flags & 1) === 1
  const segments = []
  for (let index = 0; index < vertices.length - 1; index += 1) {
    segments.push(bulgeSegment(vertices[index].point, vertices[index + 1].point, vertices[index].bulge))
  }
  if (closed) {
    segments.push(bulgeSegment(vertices[vertices.length - 1].point, vertices[0].point, vertices[vertices.length - 1].bulge))
  }

  return {
    start: vertices[0].point,
    segments,
    closed,
  }
}

function polylineProfile(entity: DxfEntity): SketchProfile | null {
  const flags = Math.round(pairNumber(entity, 70, 0))
  const isMeshLike = (flags & 16) !== 0 || (flags & 64) !== 0
  if (isMeshLike) {
    return null
  }
  const closed = (flags & 1) === 1
  const vertices = (entity.children ?? [])
    // 16 marks the points a smoothed line was pulled towards; it doesn't go through them.
    .filter((child) => child.type === 'VERTEX' && (Math.round(pairNumber(child, 70, 0)) & 16) === 0)
    .map((vertex) => ({
      point: { x: pairNumber(vertex, 10), y: pairNumber(vertex, 20) },
      bulge: pairNumber(vertex, 42, 0),
    }))

  if (vertices.length < 2) {
    return null
  }

  const segments = []
  for (let index = 0; index < vertices.length - 1; index += 1) {
    segments.push(bulgeSegment(vertices[index].point, vertices[index + 1].point, vertices[index].bulge))
  }
  if (closed) {
    segments.push(bulgeSegment(vertices[vertices.length - 1].point, vertices[0].point, vertices[vertices.length - 1].bulge))
  }

  return {
    start: vertices[0].point,
    segments,
    closed,
  }
}

/** A spline as Bézier curves, or as the lines between its points when that is all the file gives. */
function splineEntityProfile(entity: DxfEntity, matrix: AffineMatrix2D): SketchProfile | null {
  // Moved into place first, so how closely it is followed is in millimetres.
  const place = (points: Point[]) => points.map((p) => applyMatrixToPoint(p, matrix))
  const closed = (Math.round(pairNumber(entity, 70, 0)) & 1) === 1
  const controls = place(repeatedPoints(entity, 10, 20))
  const degree = Math.max(1, Math.round(pairNumber(entity, 71, 3)))
  const knots = repeatedNumbers(entity, 40).slice(0, controls.length + degree + 1)
  const weights = repeatedNumbers(entity, 41)
  const usable = controls.length > degree
    && knots.length === controls.length + degree + 1
    && knots.every((k, i) => i === 0 || k >= knots[i - 1])
    && knots[controls.length] > knots[degree]
    && weights.every((w) => w > 0)

  if (!usable) {
    const fits = place(repeatedPoints(entity, 11, 21))
    return lineStripProfile(fits.length >= 2 ? fits : controls, closed)
  }

  const at = ([x, y]: readonly [number, number]): Point => ({ x, y })
  const pieces = splineBeziers(degree, knots, controls.map((p) => [p.x, p.y] as const), weights.length === controls.length ? weights : undefined, SPLINE_FIT)
  if (pieces.length === 0) return null
  const start = at(pieces[0].a)
  const segments = pieces.map((c): Segment => (degree === 1 ? { type: 'line', to: at(c.b) } : { type: 'bezier', control1: at(c.c1), control2: at(c.c2), to: at(c.b) }))
  const end = segments[segments.length - 1].to
  if (closed && !pointsNear(end, start, 1e-6)) segments.push({ type: 'line', to: start })
  return { start, segments, closed }
}

/** An ellipse, or part of one. Its axes and angles are as seen in the drawing. */
function ellipseEntityProfile(entity: DxfEntity): SketchProfile | null {
  const center = { x: pairNumber(entity, 10), y: pairNumber(entity, 20) }
  const long = { x: pairNumber(entity, 11), y: pairNumber(entity, 21) }
  // Seen from behind, it runs the other way round.
  const ratio = pairNumber(entity, 40, 1) * (facesDown(entity) ? -1 : 1)
  const from = pairNumber(entity, 41, 0)
  const to = pairNumber(entity, 42, 2 * Math.PI)
  if (ratio === 0 || Math.hypot(long.x, long.y) === 0) return null
  const turn = (((to - from) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)
  const whole = turn < 1e-6 || turn > 2 * Math.PI - 1e-6
  return {
    ...ellipticalArc(center, long, { x: -long.y * ratio, y: long.x * ratio }, from, whole ? 2 * Math.PI : turn),
    closed: whole,
  }
}

function arcProfile(
  entity: DxfEntity,
): SketchProfile {
  const center = { x: pairNumber(entity, 10), y: pairNumber(entity, 20) }
  const startAngle = (pairNumber(entity, 50) * Math.PI) / 180
  const endAngle = (pairNumber(entity, 51) * Math.PI) / 180

  const sourceStart = {
    x: pairNumber(entity, 10) + Math.cos(startAngle) * pairNumber(entity, 40),
    y: pairNumber(entity, 20) + Math.sin(startAngle) * pairNumber(entity, 40),
  }
  const sourceEnd = {
    x: pairNumber(entity, 10) + Math.cos(endAngle) * pairNumber(entity, 40),
    y: pairNumber(entity, 20) + Math.sin(endAngle) * pairNumber(entity, 40),
  }

  return {
    start: sourceStart,
    segments: [{
      type: 'arc',
      to: sourceEnd,
      center,
      clockwise: false,
    }],
    closed: false,
  }
}

function lineEntityProfile(entity: DxfEntity): SketchProfile {
  return lineProfile(
    { x: pairNumber(entity, 10), y: pairNumber(entity, 20) },
    { x: pairNumber(entity, 11), y: pairNumber(entity, 21) },
  )
}

function circleEntityProfile(entity: DxfEntity): SketchProfile {
  return circleProfile(pairNumber(entity, 10), pairNumber(entity, 20), pairNumber(entity, 40))
}

function resolveEntityLayer(entity: DxfEntity, inheritedLayerName: string | null): string | null {
  const ownLayer = pairString(entity, 8)
  if (!ownLayer || ownLayer === '0') {
    return inheritedLayerName
  }
  return ownLayer
}

/** Where an INSERT puts its block: once, or in rows and columns. */
function insertTransforms(entity: DxfEntity, block: DxfBlock): AffineMatrix2D[] {
  const sx = pairNumber(entity, 41, 1) || 1
  const sy = pairNumber(entity, 42, 1) || 1
  const columns = Math.max(1, Math.round(pairNumber(entity, 70, 1)))
  const rows = Math.max(1, Math.round(pairNumber(entity, 71, 1)))
  if (columns * rows > MOST_ENTITIES) throw new Error(TOO_MANY)
  const place = multiplyMatrix(translationMatrix(pairNumber(entity, 10), pairNumber(entity, 20)), rotationMatrix(pairNumber(entity, 50, 0)))
  const own = multiplyMatrix(scaleMatrix(sx, sy), translationMatrix(-block.base.x, -block.base.y))

  return Array.from({ length: columns * rows }, (_, i) => {
    const step = translationMatrix((i % columns) * pairNumber(entity, 44), Math.floor(i / columns) * pairNumber(entity, 45))
    return multiplyMatrix(place, multiplyMatrix(step, own))
  })
}

/** Drawn on the back of the page, as a mirrored part can be: its X runs the other way. */
function facesDown(entity: DxfEntity): boolean {
  return pairNumber(entity, 230, 1) < -0.999
}

/** Entities whose coordinates are their own, not the drawing's, when they face down. */
const OWN_COORDINATES = new Set(['ARC', 'CIRCLE', 'LWPOLYLINE', 'POLYLINE', 'INSERT'])

/** What the shapes are read into, and what was left out of them. */
interface Reading {
  blocks: Map<string, DxfBlock>
  warnings: string[]
  /** Kinds of entity that can't be cut, by the name the user knows them by. */
  leftOut: Set<string>
  entities: number
}

function instantiateEntity(
  entity: DxfEntity,
  parentMatrix: AffineMatrix2D,
  inheritedLayerName: string | null,
  reading: Reading,
  depth = 0,
): ImportedShape[] {
  const { blocks, warnings, leftOut } = reading
  // Blocks can hold blocks: a tiny file can ask for billions of shapes.
  if (++reading.entities > MOST_ENTITIES) throw new Error(TOO_MANY)
  if (depth > 12) {
    warnings.push('Skipped deeply nested DXF INSERT hierarchy.')
    return []
  }

  const layerName = resolveEntityLayer(entity, inheritedLayerName)
  const matrix = OWN_COORDINATES.has(entity.type) && facesDown(entity) ? multiplyMatrix(parentMatrix, scaleMatrix(-1, 1)) : parentMatrix

  /** `placed` profiles are where they belong already. */
  function finalize(profile: SketchProfile | null, name: string, placed = false): ImportedShape[] {
    if (!profile) {
      return []
    }
    const converted = placed ? profile : transformProfile(profile, matrix)
    if (isProfileDegenerate(converted)) {
      return []
    }
    return [{ name, sourceType: 'dxf', layerName, profile: converted }]
  }

  switch (entity.type) {
    case 'LINE':
      return finalize(lineEntityProfile(entity), layerName || 'Line')
    case 'CIRCLE':
      return finalize(circleEntityProfile(entity), layerName || 'Circle')
    case 'ARC':
      return finalize(arcProfile(entity), layerName || 'Arc')
    case 'LWPOLYLINE':
      return finalize(lwPolylineProfile(entity), layerName || 'Polyline')
    case 'POLYLINE': {
      const profile = polylineProfile(entity)
      if (!profile) {
        warnings.push('Skipped unsupported or empty DXF POLYLINE entity.')
        return []
      }
      return finalize(profile, layerName || 'Polyline')
    }
    case 'INSERT': {
      const blockName = pairString(entity, 2)
      if (!blockName) {
        warnings.push('Skipped DXF INSERT without block name.')
        return []
      }

      const block = blocks.get(blockName)
      if (!block) {
        warnings.push(`Skipped DXF INSERT for missing block ${blockName}.`)
        return []
      }

      if (!shouldExpandInsert(entity, block)) {
        return []
      }

      return insertTransforms(entity, block).flatMap((place) => {
        const nextMatrix = multiplyMatrix(matrix, place)
        return block.entities.flatMap((child) => instantiateEntity(child, nextMatrix, layerName, reading, depth + 1))
      })
    }
    case 'ELLIPSE':
      return finalize(ellipseEntityProfile(entity), layerName || 'Ellipse')
    case 'SEQEND':
    case 'ATTDEF':
    case 'VIEWPORT':
      return []
    case 'ATTRIB':
    case 'TEXT':
    case 'MTEXT':
      leftOut.add('text')
      return []
    case 'SPLINE': {
      const profile = splineEntityProfile(entity, matrix)
      if (!profile) {
        warnings.push('Skipped unsupported or empty DXF SPLINE entity.')
        return []
      }
      return finalize(profile, layerName || 'Spline', true)
    }
    default:
      leftOut.add(entity.type.toLowerCase().replaceAll('_', ' '))
      return []
  }
}

function extractLayerNames(pairs: DxfPair[]): string[] {
  const layers = new Set<string>()
  let inGeometry = false
  let inEntities = false

  for (let index = 0; index < pairs.length; index += 1) {
    const pair = pairs[index]
    if (pair.code === 0 && pair.value === 'SECTION') {
      const next = pairs[index + 1]
      const sectionName = next?.code === 2 ? next.value : null
      inGeometry = sectionName === 'ENTITIES' || sectionName === 'BLOCKS'
      inEntities = sectionName === 'ENTITIES'
    }
    if (pair.code === 0 && pair.value === 'ENDSEC') {
      inGeometry = false
      inEntities = false
    }
    // Non-zero layer names from both ENTITIES and BLOCKS sections
    if (inGeometry && pair.code === 8 && pair.value && pair.value !== '0') {
      layers.add(pair.value)
    }
    // Layer '0' only when it appears explicitly in the ENTITIES section
    // (block-internal '0' entities just inherit from their INSERT and don't count)
    if (inEntities && pair.code === 8 && pair.value === '0') {
      layers.add('0')
    }
  }

  return [...layers].sort()
}

export function inspectDxfString(text: string): ImportInspection {
  const pairs = parsePairs(text)
  const detected = parseDxfSourceUnits(pairs)
  const layers = extractLayerNames(pairs)

  if (!detected) {
    return {
      detectedUnits: null,
      sourceUnitScale: 1,
      unitsReliable: false,
      summary: 'No supported DXF $INSUNITS value found.',
      warnings: ['No units in the file: read as mm. Check the size.'],
      layers,
    }
  }

  return {
    detectedUnits: detected.units,
    sourceUnitScale: detected.scale,
    unitsReliable: true,
    summary: 'Detected source units from DXF $INSUNITS.',
    warnings: [],
    layers,
  }
}

export function importDxfString(text: string, context: ImportContext): ImportParseResult {
  const pairs = parsePairs(text)
  const detected = parseDxfSourceUnits(pairs)
  const sourceUnits = context.sourceUnits ?? detected?.units ?? context.targetUnits
  const size = convertLength(context.sourceUnitScale ?? detected?.scale ?? 1, sourceUnits, context.targetUnits)
  const joinTolerance = Number.isFinite(context.joinTolerance) && (context.joinTolerance ?? 0) >= 0
    ? context.joinTolerance as number
    : defaultJoinTolerance(context.targetUnits)
  const allowCrossLayerJoins = context.allowCrossLayerJoins ?? false
  const entities = extractEntities(pairs)
  const reading: Reading = { blocks: extractBlocks(pairs), warnings: [], leftOut: new Set(), entities: 0 }
  const shapes = entities.filter(isModelSpaceEntity).flatMap((entity) => instantiateEntity(entity, scaleMatrix(size, size), null, reading))

  const layerFilter = context.layerFilter ?? null
  const visibleShapes = layerFilter
    ? shapes.filter((s) => layerFilter.includes(s.layerName ?? '0'))
    : shapes

  return {
    shapes: stitchShapes(
      dedupeIdenticalShapes(visibleShapes),
      joinTolerance,
      allowCrossLayerJoins,
    ),
    warnings: [...reading.warnings, ...(reading.leftOut.size > 0 ? [`Left out: ${[...reading.leftOut].join(', ')}.`] : [])],
  }
}
