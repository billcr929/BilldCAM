/**
 * Copyright 2026 Franja (Frank) Povazanj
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

import { getStockBounds } from '../../types/project'
import type { MachineOrigin, Stock } from '../../types/project'

/**
 * The machine origin described as a spot on the stock, the way the Job Setup
 * dialog offers it: one of nine X/Y points (corners, edge middles, centre) and
 * the top or bottom of the material for Z. `row` is as the sketch shows it —
 * `top` is the stock's minimum project Y, which the post-processor flips to the
 * machine's +Y side.
 */
export type OriginColumn = 'left' | 'center' | 'right'
export type OriginRow = 'top' | 'middle' | 'bottom'
export interface OriginXYAnchor {
  column: OriginColumn
  row: OriginRow
}
export type OriginZAnchor = 'top' | 'bottom'

export const ORIGIN_ROWS: readonly OriginRow[] = ['top', 'middle', 'bottom']
export const ORIGIN_COLUMNS: readonly OriginColumn[] = ['left', 'center', 'right']

const EPSILON = 1e-6

function near(a: number, b: number): boolean {
  return Math.abs(a - b) <= EPSILON * Math.max(1, Math.abs(a), Math.abs(b))
}

/** The project X/Y of an anchor on the stock's bounding box. */
export function originAnchorPoint(stock: Pick<Stock, 'profile'>, anchor: OriginXYAnchor): { x: number; y: number } {
  const bounds = getStockBounds(stock)
  const x = anchor.column === 'left' ? bounds.minX
    : anchor.column === 'right' ? bounds.maxX
      : (bounds.minX + bounds.maxX) / 2
  const y = anchor.row === 'top' ? bounds.minY
    : anchor.row === 'bottom' ? bounds.maxY
      : (bounds.minY + bounds.maxY) / 2
  return { x, y }
}

/** The X/Y anchor the origin sits on, or null for a point picked anywhere else. */
export function originXYAnchor(origin: Pick<MachineOrigin, 'x' | 'y'>, stock: Pick<Stock, 'profile'>): OriginXYAnchor | null {
  for (const row of ORIGIN_ROWS) {
    for (const column of ORIGIN_COLUMNS) {
      const point = originAnchorPoint(stock, { column, row })
      if (near(point.x, origin.x) && near(point.y, origin.y)) return { column, row }
    }
  }
  return null
}

/** The project Z of a Z anchor: the stock top is its thickness, the bed is 0. */
export function originZAnchorHeight(stock: Pick<Stock, 'thickness'>, anchor: OriginZAnchor): number {
  return anchor === 'top' ? stock.thickness : 0
}

/** The Z anchor the origin sits on, or null for any other height. */
export function originZAnchor(origin: Pick<MachineOrigin, 'z'>, stock: Pick<Stock, 'thickness'>): OriginZAnchor | null {
  if (near(origin.z, stock.thickness)) return 'top'
  if (near(origin.z, 0)) return 'bottom'
  return null
}

/**
 * The origin after the stock changes from `before` to `after`: an origin on
 * an anchor stays on that anchor, so the zero the user chose follows the stock
 * and every exported toolpath with it. A point picked anywhere else, or a Z
 * the caller manages itself (`keepZ`, layered stock), is left where it is.
 */
export function originFollowingStock(
  origin: MachineOrigin,
  before: Pick<Stock, 'profile' | 'thickness'>,
  after: Pick<Stock, 'profile' | 'thickness'>,
  options: { keepZ?: boolean } = {},
): MachineOrigin {
  const xy = originXYAnchor(origin, before)
  const z = options.keepZ ? null : originZAnchor(origin, before)
  const point = xy ? originAnchorPoint(after, xy) : { x: origin.x, y: origin.y }
  return {
    ...origin,
    x: point.x,
    y: point.y,
    z: z ? originZAnchorHeight(after, z) : origin.z,
  }
}
