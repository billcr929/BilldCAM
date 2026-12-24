import { expect, test, type Page } from '@playwright/test';
import { closeSettings, openSettings, settings } from './ui';

// The Settings window: its tree and pages, the Tested ticks, and what it sets.

test.use({ storageState: { cookies: [], origins: [] } });

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('view-2d')).toBeVisible();
});

const tree = (page: Page) => settings(page).getByRole('navigation');
const detail = (page: Page) => settings(page).getByTestId('settings-page');
const units = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): { units: string } } }).billdcam.getDocument().units);

test('a part shows what it does, its phase and its project, and keeps its tick', async ({ page }) => {
  await openSettings(page);
  // The first phase is open; the others unfold.
  await expect(tree(page).getByRole('button', { name: 'Simulator' })).toBeVisible();
  await expect(tree(page).getByRole('button', { name: 'V-carve Off', exact: true })).toHaveCount(0);
  await tree(page).getByRole('button', { name: 'V-carving', exact: true }).click();
  await tree(page).getByRole('button', { name: 'V-carve clearing Off' }).click();
  await expect(detail(page).getByRole('heading')).toHaveText('V-carve clearing');
  for (const text of ['5 V-carving', 'Ready to test', 'Ramps, V-carve', 'Sunk panel']) await expect(detail(page)).toContainText(text);
  await detail(page).getByRole('checkbox', { name: 'Tested: V-carve clearing' }).check();
  await expect(detail(page)).toContainText(/Tested \d/);
  await expect(tree(page).getByRole('button', { name: '5 V-carving 1/2' })).toBeVisible();

  await page.reload();
  await openSettings(page);
  await expect(detail(page).getByRole('checkbox', { name: 'Tested: V-carve clearing' })).toBeChecked();
  await expect(detail(page).getByRole('checkbox', { name: 'Tested: V-carve', exact: true })).not.toBeChecked();

  await tree(page).getByRole('button', { name: 'Being built' }).last().click();
  await expect(detail(page).getByRole('checkbox')).toHaveCount(0);
  await expect(detail(page)).toContainText('Faster big jobs');
});

test('a phase is switched on by itself', async ({ page }) => {
  await openSettings(page);
  await detail(page).getByRole('button', { name: '2 Toolpaths from shapes' }).click();
  await detail(page).getByRole('button', { name: 'All on' }).click();
  await closeSettings(page);
  await page.getByRole('menuitem', { name: 'CAM', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Pocket…' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'V-carve…' })).toHaveCount(0);
});

test('the depth map starts on greyscale, or as set', async ({ page }) => {
  const shading = page.getByRole('group', { name: 'Depth shading' });
  await expect(shading.getByRole('button', { name: 'Greyscale' })).toHaveAttribute('aria-pressed', 'true');
  await openSettings(page);
  await tree(page).getByRole('button', { name: '2D view' }).click();
  await detail(page).getByRole('button', { name: 'Off' }).click();
  await closeSettings(page);
  await expect(shading.getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(shading.getByRole('button', { name: 'Off' })).toHaveAttribute('aria-pressed', 'true');
});

test('units for new jobs leave the open one alone, and keys stay out of the drawing', async ({ page }) => {
  await openSettings(page);
  await tree(page).getByRole('button', { name: 'Units' }).click();
  await detail(page).getByRole('group', { name: 'New jobs' }).getByRole('button', { name: 'mm' }).click();
  await page.keyboard.press('c');
  await closeSettings(page);
  await expect(page.getByRole('toolbar', { name: 'Tools' }).getByRole('button', { name: 'Circle' })).toHaveAttribute('aria-pressed', 'false');
  expect(await units(page)).toBe('in');
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New' }).click();
  expect(await units(page)).toBe('mm');
  await page.reload();
  await expect.poll(() => units(page)).toBe('mm');
});
