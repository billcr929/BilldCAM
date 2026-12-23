import { expect, test, type Page } from '@playwright/test';

// The arrow on a picked shape: its size, clicking and dragging it up and down.

let errors: string[] = [];
interface Doc {
  steps: { name: string; kind: string; start: { kind: string }; go: { kind: string; d?: number } }[];
  sketch: { curves: Record<string, { r?: number }> };
}
const getDoc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): Doc } }).billdcam.getDocument());
const arrow = (page: Page) => page.getByRole('group', { name: 'On the shape' });
const inches = (d: number | undefined) => +(d! / 25.4).toFixed(4);

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  await expect(page.getByTestId('view-2d')).toBeVisible();
  await page.evaluate(() => (window as unknown as { billdcam: { fitView(...b: number[]): void } }).billdcam.fitView(-6 * 25.4, -6 * 25.4, 6 * 25.4, 6 * 25.4));
});
test.afterEach(() => expect(errors, 'errors in the page').toEqual([]));

async function clickAt(page: Page, xIn: number, yIn: number) {
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const scale = Math.min(box.width - 80, box.height - 80) / 12;
  const [x, y] = [box.x + box.width / 2 + xIn * scale, box.y + box.height / 2 - yIn * scale];
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
}
async function circle(page: Page, r: number) {
  await page.keyboard.press('c');
  await clickAt(page, 0, 0);
  await clickAt(page, r, 0);
  await page.keyboard.press('Escape');
  await clickAt(page, r, 0);
}
/** Drag the arrow by this many pixels, in a few moves. */
async function drag(page: Page, dy: number) {
  const b = (await arrow(page).getByRole('button', { name: /Pull|Goes/ }).boundingBox())!;
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 5; i++) await page.mouse.move(x, y + (dy * i) / 5);
  await page.mouse.up();
}

test('sizes a circle, extrudes it with a click, then cuts into it from its top', async ({ page }) => {
  await circle(page, 2);
  const spot = (await arrow(page).getByRole('button', { name: 'Pull up or down' }).boundingBox())!;
  await arrow(page).getByRole('button', { name: 'Pull up or down' }).click();
  expect(await arrow(page).getByRole('button', { name: 'Goes up' }).boundingBox()).toEqual(spot);
  await page.keyboard.press('Escape');
  await arrow(page).getByLabel('Shape Dia').fill('3');
  await arrow(page).getByLabel('Shape Dia').press('Enter');
  expect(inches(Object.values((await getDoc(page)).sketch.curves)[0]!.r)).toBe(1.5);

  await arrow(page).getByRole('button', { name: 'Pull up or down' }).click();
  await expect(arrow(page).getByLabel('How far')).toBeFocused();
  await expect(arrow(page).getByLabel('How far')).toHaveValue('0.5');
  await page.keyboard.type('0.75');
  await expect(page.getByRole('group', { name: 'Build', exact: true }).getByLabel('Distance')).toHaveValue('0.75');
  await page.keyboard.press('Enter');
  await expect(arrow(page)).toHaveCount(0);

  // A smaller circle on it: up, then a second click for down.
  await circle(page, 0.5);
  await arrow(page).getByRole('button', { name: 'Pull up or down' }).click();
  // The arrow stays put, so a second click in the same spot turns it over.
  const before = await arrow(page).getByRole('button', { name: 'Goes up' }).boundingBox();
  await page.mouse.click(before!.x + before!.width / 2, before!.y + before!.height / 2);
  await expect(arrow(page).getByRole('button', { name: 'Goes down' })).toBeVisible();
  await expect(arrow(page).getByRole('button', { name: 'Cut', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await arrow(page).getByLabel('How far').fill('0.2');
  await arrow(page).getByRole('button', { name: 'OK' }).click();

  const { steps } = await getDoc(page);
  expect(steps.map((s) => [s.name, s.start.kind, inches(s.go.d)])).toEqual([['Extrude1', 'sketch', 0.75], ['Pocket1', 'top', 0.2]]);
});

test('drags up and down in 2D and 3D, starting on what is built', async ({ page }) => {
  await circle(page, 2);
  await drag(page, -60);
  const box = arrow(page).getByLabel('How far');
  const up = Number(await box.inputValue());
  expect(up).toBeGreaterThan(0.5);
  await page.keyboard.press('Enter');
  await circle(page, 0.5);

  await page.getByRole('button', { name: '3D', exact: true }).click();
  await drag(page, -40);
  await expect(arrow(page).getByRole('button', { name: 'Goes up' })).toBeVisible();
  // Back down past where it started, it cuts.
  await drag(page, 70);
  await expect(arrow(page).getByRole('button', { name: 'Goes down' })).toBeVisible();
  const depth = Number(await box.inputValue());
  expect(depth).toBeGreaterThan(0);
  // From above there is no up on the screen; dragging still works.
  await page.locator('.view-buttons').getByRole('button', { name: 'Top', exact: true }).click();
  await drag(page, -120);
  await expect(arrow(page).getByRole('button', { name: 'Goes up' })).toBeVisible();
  await arrow(page).getByRole('button', { name: 'OK' }).click();
  const { steps } = await getDoc(page);
  expect(steps.map((s) => [s.kind, s.start.kind])).toEqual([['extrude', 'sketch'], ['extrude', 'top']]);
});

test('carves from the arrow, Esc backs out, and open lines get no arrow', async ({ page }) => {
  await circle(page, 2);
  await arrow(page).getByRole('button', { name: 'Pull up or down' }).click();
  await page.keyboard.press('Enter');
  await circle(page, 1);
  await arrow(page).getByRole('button', { name: 'Pull up or down' }).click();
  await page.keyboard.press('Escape');
  await expect(arrow(page).getByLabel('How far')).toHaveCount(0);
  expect((await getDoc(page)).steps).toHaveLength(1);
  await arrow(page).getByRole('button', { name: 'Pull up or down' }).click();
  await arrow(page).getByRole('button', { name: 'Carve', exact: true }).click();
  await expect(arrow(page).getByLabel('How far')).toHaveValue('0.1');
  await arrow(page).getByRole('button', { name: 'OK' }).click();
  expect((await getDoc(page)).steps.map((s) => s.name)).toEqual(['Extrude1', 'Carve1']);

  await page.keyboard.press('l');
  await clickAt(page, -4, 4);
  await clickAt(page, -3, 5);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await clickAt(page, -3.5, 4.5);
  await expect(page.getByRole('group', { name: 'Selection' })).toBeVisible();
  await expect(arrow(page)).toHaveCount(0);
});
