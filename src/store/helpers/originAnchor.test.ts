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

import assert from 'node:assert/strict'
import { newProject, rectProfile } from '../../types/project'
import type { BlockStock, MachineOrigin } from '../../types/project'
import {
  originAnchorPoint,
  originFollowingStock,
  originXYAnchor,
  originZAnchor,
} from './originAnchor'

function block(width: number, height: number, thickness: number): BlockStock {
  const base = newProject().stock as BlockStock
  return { ...base, profile: rectProfile(0, 0, width, height), thickness }
}

function origin(x: number, y: number, z: number): MachineOrigin {
  return { name: 'Origin', x, y, z, visible: true }
}

const small = block(4, 3, 0.75)
const large = block(24, 12, 1)

// Anchor points: top is minimum project Y, bottom is maximum.
assert.deepEqual(originAnchorPoint(small, { column: 'left', row: 'bottom' }), { x: 0, y: 3 })
assert.deepEqual(originAnchorPoint(small, { column: 'right', row: 'top' }), { x: 4, y: 0 })
assert.deepEqual(originAnchorPoint(small, { column: 'center', row: 'middle' }), { x: 2, y: 1.5 })

// The default block origin is the bottom-left corner on top of the material.
const fresh = newProject()
assert.deepEqual(originXYAnchor(fresh.origin, fresh.stock), { column: 'left', row: 'bottom' })
assert.equal(originZAnchor(fresh.origin, fresh.stock), 'top')

// A picked point is no anchor.
assert.equal(originXYAnchor(origin(1.234, 0.5, 0.75), small), null)
assert.equal(originZAnchor(origin(0, 0, 0.3), small), null)
assert.equal(originZAnchor(origin(0, 0, 0), small), 'bottom')

// Thickness change: Z zero on top follows the new top (the bug this fixes).
const thicker = block(4, 3, 1)
assert.deepEqual(originFollowingStock(origin(0, 3, 0.75), small, thicker), origin(0, 3, 1))

// Resize: every anchor stays on its spot.
assert.deepEqual(originFollowingStock(origin(2, 1.5, 0), small, large), origin(12, 6, 0))
assert.deepEqual(originFollowingStock(origin(4, 0, 0.75), small, large), origin(24, 0, 1))

// A picked point and a custom Z are left alone.
assert.deepEqual(originFollowingStock(origin(1.234, 0.5, 0.3), small, large), origin(1.234, 0.5, 0.3))

// Layered stock manages its own Z.
assert.deepEqual(originFollowingStock(origin(0, 3, 0.75), small, large, { keepZ: true }), origin(0, 12, 0.75))

console.log('originAnchor tests passed')
