import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

test('a crash shows a message, and the job can still be saved', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('view-2d')).toBeVisible();
  await page.getByRole('button', { name: 'Add layer' }).click();
  // Break something every length on screen needs, then draw the screen again.
  await page.evaluate(() => {
    Number.prototype.toFixed = () => {
      throw new Error('Broken on purpose');
    };
    // In the same step: anything else that draws would crash first and take the button away.
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'mm')!.click();
  });
  const crash = page.getByRole('alertdialog', { name: 'BilldCAM stopped working' });
  await expect(crash).toContainText('Broken on purpose');
  const wait = page.waitForEvent('download');
  await crash.getByRole('button', { name: 'Save a copy…' }).click();
  const saved = JSON.parse(readFileSync(await (await wait).path(), 'utf8')) as { layers: unknown[] };
  expect(saved.layers.length).toBeGreaterThan(1);
  await crash.getByRole('button', { name: 'Restart' }).click();
  await expect(page.getByTestId('view-2d')).toBeVisible();
  await expect(crash).toHaveCount(0);
});
