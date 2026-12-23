import { expect, test } from '@playwright/test';

test.use({ launchOptions: { args: ['--js-flags=--expose-gc'] } });

test('Open still asks for a file when the browser clears memory right then', async ({ page }) => {
  await page.addInitScript(() => {
    const click = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function () {
      click.call(this);
      const { gc } = window as unknown as { gc: () => void };
      gc();
      setTimeout(gc, 0);
    };
  });
  // Listen from the start: the browser takes a moment to begin reporting file choosers.
  page.on('filechooser', () => {});
  await page.goto('/');
  await expect(page.getByText('Untitled.billd')).toBeVisible();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }), page.keyboard.press('Control+o')]);
  await chooser.setFiles({ name: 'shelf.billd', mimeType: 'application/json', buffer: Buffer.from('{"format":"billdcam","version":1,"units":"in","layers":[{"id":"L1","name":"Parts"}]}') });
  await expect(page.getByText('shelf.billd')).toBeVisible();
});
