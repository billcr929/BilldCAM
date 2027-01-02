import { expect, test, type Page } from '@playwright/test';

test.use({ launchOptions: { args: ['--js-flags=--expose-gc'] } });

/** From now on, the browser clears memory whenever a file is asked for. */
async function clearsMemory(page: Page) {
  await page.addInitScript(() => {
    const click = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function () {
      click.call(this);
      const { gc } = window as unknown as { gc: () => void };
      gc();
      setTimeout(gc, 0);
    };
  });
}

test('Open still asks for a file when the browser clears memory right then', async ({ page }) => {
  await clearsMemory(page);
  // Listen from the start: the browser takes a moment to begin reporting file choosers.
  page.on('filechooser', () => {});
  await page.goto('/');
  await expect(page.getByText('Untitled.billd')).toBeVisible();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), page.keyboard.press('Control+o')]);
  await chooser.setFiles({ name: 'shelf.billd', mimeType: 'application/json', buffer: Buffer.from('{"format":"billdcam","version":1,"units":"in","layers":[{"id":"L1","name":"Parts"}]}') });
  await expect(page.getByText('shelf.billd')).toBeVisible();
});

test('a G-code file still opens when the browser clears memory before it is picked', async ({ page }) => {
  await clearsMemory(page);
  await page.goto('/');
  await page.getByRole('menuitem', { name: 'CAM' }).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('menuitem', { name: 'Simulate G-code file…' }).click()]);
  await page.evaluate(() => (window as unknown as { gc: () => void }).gc());
  await chooser.setFiles('src/cam/samples/vcarve-style.tap');
  await expect(page.getByRole('group', { name: 'Simulation' }).getByText('V-Carve 1')).toBeVisible();
});
