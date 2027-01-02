import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// Autosave: work comes back after the app goes away without a save.

async function drawCircle(page: Page) {
  await expect(page.getByTestId('view-2d')).toBeVisible();
  await page.keyboard.press('c');
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
  await page.mouse.move(x + 90, y);
  await page.mouse.click(x + 90, y);
  await expect.poll(() => curves(page)).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
}
const curves = (page: Page) =>
  page.evaluate(() => Object.keys((window as unknown as { billdcam: { getDocument(): { sketch: { curves: object } } } }).billdcam.getDocument().sketch.curves).length);
const copies = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('billdcam.autosave')).length);
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Unsaved work' });

test('offers unsaved work after a crash, and saves it under a new name', async ({ page }) => {
  await page.goto('/');
  await drawCircle(page);
  const [saved] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
  const before = readFileSync((await saved.path())!, 'utf8');
  await expect.poll(() => copies(page)).toBe(0);

  await drawCircle(page);
  await expect.poll(() => copies(page)).toBe(1);
  const count = await curves(page);
  await page.reload();
  await expect(dialog(page)).toContainText('job.billd');
  expect(await curves(page)).toBe(0);
  await dialog(page).getByRole('button', { name: 'Open' }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await curves(page)).toBe(count);
  await expect(page.locator('.file-name')).toHaveText('job (recovered).billd •');
  await expect.poll(() => copies(page)).toBe(1);

  // Still there if it crashes again before being saved.
  await page.reload();
  await dialog(page).getByRole('button', { name: 'Open' }).click();
  const [again] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
  expect(again.suggestedFilename()).toBe('job (recovered).billd');
  expect(readFileSync((await again.path())!, 'utf8')).not.toBe(before);
  await expect.poll(() => copies(page)).toBe(0);
  await page.reload();
  await expect(page.getByTestId('view-2d')).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
});

test('Not now keeps the work for next time, Delete removes it', async ({ page }) => {
  await page.goto('/');
  await drawCircle(page);
  await expect.poll(() => copies(page)).toBe(1);
  await page.reload();
  await dialog(page).getByRole('button', { name: 'Not now' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await page.reload();
  await dialog(page).getByRole('button', { name: 'Delete' }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await copies(page)).toBe(0);
});

test('a second window does not offer work that is still open in the first', async ({ page, context }) => {
  await page.goto('/');
  await drawCircle(page);
  await expect.poll(() => copies(page)).toBe(1);
  const second = await context.newPage();
  await second.goto('/');
  await expect(second.getByTestId('view-2d')).toBeVisible();
  await second.waitForTimeout(500);
  await expect(dialog(second)).toHaveCount(0);
});
