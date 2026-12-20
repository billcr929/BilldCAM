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

/**
 * Job Setup dialog smoke (BilldCAM #2): stock size and the X/Y and Z zero on
 * one screen. The preview follows every draft change before OK, OK applies the
 * stock and origin together, Cancel changes nothing, and an anchored zero
 * follows a later stock change.
 */

import { test, expect } from './fixtures'
import { getProject } from './helpers'
import type { Page } from '@playwright/test'

interface StockSnapshot {
  meta: { units: 'mm' | 'inch' }
  stock: { thickness: number; profile: { start: { x: number; y: number }; segments: Array<{ to: { x: number; y: number } }> } }
  origin: { x: number; y: number; z: number }
}

async function snapshot(page: Page): Promise<StockSnapshot> {
  return await getProject(page) as unknown as StockSnapshot
}

function stockSize(project: StockSnapshot): { width: number; height: number } {
  const points = [project.stock.profile.start, ...project.stock.profile.segments.map((segment) => segment.to)]
  const xs = points.map((point) => point.x)
  const ys = points.map((point) => point.y)
  return { width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) }
}

test('Job Setup previews draft changes and applies stock and zero on OK', async ({ app }) => {
  const { page } = app
  await page.locator('[data-command="job-setup"]').click()
  const dialog = page.getByTestId('job-setup-dialog')
  await expect(dialog).toBeVisible()

  // A new project zeroes on the bottom-left corner, on top of the material.
  await expect(page.getByTestId('job-setup-xy-bottom-left')).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByTestId('job-setup-z-top')).toHaveAttribute('aria-checked', 'true')

  // The preview follows each draft before OK.
  await page.locator('#job-setup-width').fill('24')
  await page.locator('#job-setup-height').fill('12')
  await page.locator('#job-setup-thickness').fill('1')
  await expect(page.getByTestId('job-setup-preview-width')).toHaveText('24 in')
  await expect(page.getByTestId('job-setup-preview-height')).toHaveText('12 in')
  await expect(page.getByTestId('job-setup-preview-thickness')).toHaveText('1 in')

  await page.getByTestId('job-setup-xy-middle-center').click()
  await page.getByTestId('job-setup-z-bottom').click()
  const zero = page.getByTestId('job-setup-preview-zero')
  await expect(zero).toHaveAttribute('data-column', 'center')
  await expect(zero).toHaveAttribute('data-row', 'middle')
  await expect(zero).toHaveAttribute('data-z', 'bottom')
  await expect(page.getByTestId('job-setup-xy-label')).toHaveText('Center')

  // Nothing is applied until OK.
  expect(stockSize(await snapshot(page))).toEqual({ width: 4, height: 3 })

  await page.getByTestId('job-setup-ok').click()
  await expect(dialog).toBeHidden()

  const project = await snapshot(page)
  expect(stockSize(project)).toEqual({ width: 24, height: 12 })
  expect(project.stock.thickness).toBe(1)
  const minX = project.stock.profile.start.x
  const minY = project.stock.profile.start.y
  expect(project.origin.x).toBeCloseTo(minX + 12, 9)
  expect(project.origin.y).toBeCloseTo(minY + 6, 9)
  expect(project.origin.z).toBe(0)
  await expect(page.locator('.statusbar-stock-dimensions')).toHaveText('Stock: 24 × 12 × 1 inch')
})

test('Job Setup Cancel leaves the job unchanged and an anchored zero follows a new thickness', async ({ app }) => {
  const { page } = app
  const before = await snapshot(page)

  // The status-bar stock size opens the same dialog.
  await page.locator('.statusbar-stock-dimensions').click()
  await page.locator('#job-setup-thickness').fill('2')
  await page.getByTestId('job-setup-xy-top-right').click()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByTestId('job-setup-dialog')).toBeHidden()
  const cancelled = await snapshot(page)
  expect(cancelled.stock).toEqual(before.stock)
  expect(cancelled.origin).toEqual(before.origin)
  expect(cancelled.meta.units).toBe(before.meta.units)

  // Changing only the thickness keeps Z zero on top of the material.
  await page.locator('[data-command="job-setup"]').click()
  await page.locator('#job-setup-thickness').fill('1.5')
  await page.getByTestId('job-setup-ok').click()
  const after = await snapshot(page)
  expect(after.stock.thickness).toBe(1.5)
  expect(after.origin).toEqual({ ...before.origin, z: 1.5 })
})

test('Job Setup converts the drafts when the units change', async ({ app }) => {
  const { page } = app
  await page.locator('[data-command="job-setup"]').click()
  await page.getByTestId('job-setup-units-mm').click()
  await expect(page.locator('#job-setup-width')).toHaveValue('101.6')
  await expect(page.locator('#job-setup-thickness')).toHaveValue('19.05')
  await page.getByTestId('job-setup-ok').click()
  const project = await snapshot(page)
  expect(project.meta.units).toBe('mm')
  expect(project.stock.thickness).toBeCloseTo(19.05, 6)
  expect(project.origin.z).toBeCloseTo(19.05, 6)
})
