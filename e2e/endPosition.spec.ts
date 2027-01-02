import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { openSetup, setup } from './ui';

// Where the bit goes when the job is done, from stock setup to the saved G-code.

const cam = (page: Page) => page.getByRole('complementary', { name: 'CAM panel' });

async function at(page: Page, x: number, y: number) {
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const scale = Math.min(box.width - 80, box.height - 80) / 12;
  await page.mouse.move(box.x + box.width / 2 + x * scale, box.y + box.height / 2 - y * scale);
  await page.mouse.click(box.x + box.width / 2 + x * scale, box.y + box.height / 2 - y * scale);
}

/** A 4" disc, extruded, with stock setup open. */
async function disc(page: Page) {
  await page.evaluate(() => (window as unknown as { billdcam: { fitView(...b: number[]): void } }).billdcam.fitView(-152.4, -152.4, 152.4, 152.4));
  await page.keyboard.press('c');
  await at(page, 0, 0);
  await at(page, 2, 0);
  await page.keyboard.press('Escape');
  await at(page, 2, 0);
  await page.getByRole('button', { name: 'Extrude', exact: true }).click();
  await page.getByRole('group', { name: 'Build' }).getByRole('button', { name: 'OK' }).click();
  await openSetup(page);
}

const go = (page: Page) => setup(page).getByRole('group', { name: 'End position' }).getByText('Go to');

test('the bit goes where it is told when the job is done', async ({ page }) => {
  page.on('dialog', (d) => void d.accept());
  await page.goto('/');
  await disc(page);
  await expect(setup(page).getByLabel('End X')).toHaveCount(0);
  await go(page).click();
  await expect(setup(page).getByLabel('End height')).toHaveValue('0.200');
  for (const [box, v] of [['End X', '-2'], ['End Y', '30'], ['End height', '3']] as const) {
    await setup(page).getByLabel(box).fill(v);
    await setup(page).getByLabel(box).press('Enter');
  }
  await setup(page).getByRole('button', { name: 'OK' }).click();

  await cam(page).getByLabel('New toolpath').selectOption('profileOutside');
  await at(page, 2, 0);
  await page.keyboard.press('Escape');
  const [d] = await Promise.all([page.waitForEvent('download'), cam(page).getByRole('button', { name: /Save G-code/ }).click()]);
  const lines = readFileSync((await d.path())!, 'utf8').trimEnd().split('\n').slice(-4);
  expect(lines.map((l) => l.replace(/^N\d+ /, ''))).toEqual(['G0 Z3.0000', 'M5', 'G0 X-2.0000 Y30.0000', 'M30']);

  // A new job stays put until told, then starts from the last spot used.
  await page.getByRole('menuitem', { name: 'File' }).click();
  await page.getByRole('menuitem', { name: 'New' }).click();
  await disc(page);
  await expect(setup(page).getByLabel('End X')).toHaveCount(0);
  await go(page).click();
  await expect(setup(page).getByLabel('End Y')).toHaveValue('30.000');
});
