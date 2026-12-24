import { expect, test, type Page, type Route } from '@playwright/test';
import { serializeDocument } from '../src/core/file';
import { makeJob } from '../src/safety/jobs';

// Long calculations run in the background: the window stays usable, they say
// so, and they can be cancelled and started again.

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('filechooser', () => {});
});
test.afterEach(() => expect(errors, 'errors in the page').toEqual([]));

/** Keeps a background worker from starting, as if its work took very long. */
async function hold(page: Page, worker: RegExp) {
  const held: Route[] = [];
  let holding = true;
  await page.route(worker, (route) => (holding ? void held.push(route) : route.continue()));
  return async () => {
    holding = false;
    for (const r of held) await r.continue().catch(() => {}); // Its worker may have been ended.
  };
}

async function openJob(page: Page) {
  await page.goto('/');
  await expect(page.getByTestId('view-2d')).toBeVisible();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Control+o')]);
  await chooser.setFiles({ name: 'job.billd', mimeType: 'application/json', buffer: Buffer.from(serializeDocument(makeJob(7).doc)) });
  return page.getByRole('complementary', { name: 'CAM panel' });
}

test('toolpaths say they are being calculated, and can be cancelled', async ({ page }) => {
  const letGo = await hold(page, /\/worker-[^/]*\.js/);
  const cam = await openJob(page);
  await expect(cam.getByText('Calculating toolpaths')).toBeVisible();
  // The window isn't waiting for it.
  await page.keyboard.press('Control+a');
  await expect(page.getByText(/selected/).first()).toBeVisible();
  await cam.getByRole('button', { name: 'Cancel calculating' }).click();
  await expect(cam.getByText('Toolpaths not calculated')).toBeVisible();
  await letGo();
  await cam.getByRole('button', { name: 'Calculate', exact: true }).click();
  await expect(cam.getByText('Toolpaths not calculated')).toHaveCount(0);
  await expect(cam.getByRole('button', { name: 'Save G-code' })).toBeEnabled();
});

test('the simulator can be cancelled and started again', async ({ page }) => {
  test.setTimeout(90_000); // Drawing the wood without a graphics card is slow.
  const letGo = await hold(page, /\/simWorker-[^/]*\.js/);
  const cam = await openJob(page);
  await cam.getByRole('button', { name: 'Simulate', exact: true }).click();
  const screen = page.getByRole('region', { name: 'Simulator' });
  await screen.getByRole('button', { name: 'Cancel' }).click();
  await expect(screen.getByText('Not simulated')).toBeVisible();
  await letGo();
  await screen.getByRole('button', { name: 'Simulate', exact: true }).click();
  await expect(screen.getByRole('group', { name: 'Simulation' })).toBeVisible({ timeout: 30_000 });
});
