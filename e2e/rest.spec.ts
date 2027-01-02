import { expect, test, type Page } from '@playwright/test';
import { noProblems, openSetup, rightPanel, setup, simulate } from './ui';

// A smaller bit behind a pocket cuts only what the bigger one left.

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  await expect(page.getByTestId('view-2d')).toBeVisible();
});
test.afterEach(() => {
  expect(errors, 'errors in the page').toEqual([]);
});

const cam = (page: Page) => page.getByRole('complementary', { name: 'CAM panel' });
async function type(page: Page, label: string, v: string) {
  const box = rightPanel(page).getByRole('textbox', { name: label, exact: true });
  await box.fill(v);
  await box.press('Enter');
}
const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

test('rest machining from the pocket’s settings', async ({ page }) => {
  // A tray with a finger slot, too narrow for the 1/4" bit, between its two halves.
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="6in" height="4in" viewBox="0 0 6 4"><path fill="none" stroke="black" d="M0.5 0.5H2.5V1.9H3.5V0.5H5.5V3.5H3.5V2.1H2.5V3.5H0.5Z"/></svg>';
  await page.getByTestId('import-file').setInputFiles({ name: 'tray.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svg) });
  await expect(page.getByRole('status')).toContainText('Imported');
  await openSetup(page);
  await setup(page).getByRole('button', { name: 'Size' }).click();
  for (const [l, v] of [['Width (X)', '6'], ['Depth (Y)', '4'], ['Thickness', '0.75']] as const) await type(page, l, v);
  await setup(page).getByRole('button', { name: 'OK' }).click();
  await page.keyboard.press('Control+a');
  await cam(page).getByLabel('New toolpath').selectOption('pocket');
  await type(page, 'Cut depth', '0.25');

  const pocket = cam(page).getByTestId('toolpath-0');
  await expect(pocket).toContainText('1/4" Flat End Mill · 0.250"');
  await pocket.getByLabel('Rest machining').click();
  const rest = cam(page).getByTestId('toolpath-1');
  await expect(rest).toContainText('Pocket 1 rest');
  await expect(rest).toContainText('1/8" Flat End Mill · 0.250"');
  await expect(cam(page).locator('.tp-error')).toHaveCount(0);
  await shot(page, '1-rest-tick');
  // The bits offered are all smaller than the pocket's.
  expect((await pocket.getByLabel('Rest bit').locator('option').allTextContents()).filter((t) => /1\/4|1\/2/.test(t))).toEqual([]);

  // Its own settings: a bit and how it cuts, but no shapes or depths.
  await rest.getByRole('button', { name: 'Settings for Pocket 1 rest' }).click();
  await expect(rest.getByLabel('Feed rate')).toBeVisible();
  await expect(rest.getByLabel('Cut depth')).toHaveCount(0);
  await expect(rest.getByLabel('Rest machining')).toHaveCount(0);
  await shot(page, '2-rest-row');

  // The bigger bit's size is its own, so turning the pocket off changes nothing here (Bill, 12-27).
  const before = await rest.textContent();
  await cam(page).getByLabel('Cut Pocket 1', { exact: true }).click();
  await expect(rest).toHaveText(before!);
  await cam(page).getByLabel('Cut Pocket 1', { exact: true }).click();
  await expect(cam(page).locator('.tp-error')).toHaveCount(0);
  await simulate(page).then(noProblems);
  await shot(page, '3-simulated');
});
