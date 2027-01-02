import { expect, test, type Page } from '@playwright/test';

// Areas split where lines cross, and the Trim tool.

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  await expect(page.getByTestId('view-2d')).toBeVisible();
  await page.evaluate(() => (window as unknown as { billdcam: { fitView(...b: number[]): void } }).billdcam.fitView(0, 0, 12 * 25.4, 12 * 25.4));
});

test.afterEach(() => {
  expect(errors, 'errors in the page').toEqual([]);
});

interface Doc {
  sketch: { points: Record<string, { x: number; y: number }>; curves: Record<string, { id: string; kind: string }> };
  steps: { name: string; profiles: { kind: string; key: string }[] }[];
}
const getDoc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): Doc } }).billdcam.getDocument());
const kinds = async (page: Page) => Object.values((await getDoc(page)).sketch.curves).map((c) => c.kind);

async function at(page: Page, xIn: number, yIn: number): Promise<[number, number]> {
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const side = 12 * 25.4;
  const scale = Math.min((box.width - 80) / side, (box.height - 80) / side);
  return [box.x + box.width / 2 + (xIn * 25.4 - side / 2) * scale, box.y + box.height / 2 - (yIn * 25.4 - side / 2) * scale];
}
async function clickAt(page: Page, xIn: number, yIn: number) {
  const [x, y] = await at(page, xIn, yIn);
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
}
/** Colour under a spot on the canvas. */
async function colorAt(page: Page, xIn: number, yIn: number): Promise<number[]> {
  const [x, y] = await at(page, xIn, yIn);
  return page.getByTestId('view-2d').evaluate(
    (el, [px, py]) => {
      const c = el as HTMLCanvasElement;
      const r = c.getBoundingClientRect();
      const k = c.width / r.width;
      return [...c.getContext('2d')!.getImageData(Math.round((px! - r.left) * k), Math.round((py! - r.top) * k), 1, 1).data.slice(0, 3)];
    },
    [x, y],
  );
}
const isRed = ([r, g, b]: number[]) => r! > 180 && g! < 120 && b! < 120;

/** Two circles of radius 2.5, centres at 4,6 and 7,6. */
async function twoCircles(page: Page) {
  await page.keyboard.press('c');
  for (const x of [4, 7]) {
    await clickAt(page, x, 6);
    await clickAt(page, x, 8.5);
  }
  await page.keyboard.press('s');
}

test('shows the piece a click removes, then trims two circles into one outline', async ({ page }) => {
  await twoCircles(page);
  await page.keyboard.press('x');
  await expect(page.getByRole('button', { name: 'Trim' })).toHaveAttribute('aria-pressed', 'true');

  // Over the left circle's right side, inside the other circle.
  await page.mouse.move(...(await at(page, 6.5, 6)));
  await expect.poll(async () => isRed(await colorAt(page, 6.5, 6))).toBe(true);
  // The rest of that circle stays as it was, and nothing is cut yet.
  expect(isRed(await colorAt(page, 1.5, 6))).toBe(false);
  expect(await kinds(page)).toEqual(['circle', 'circle']);

  await clickAt(page, 6.5, 6);
  expect(await kinds(page)).toEqual(['arc', 'circle']);
  await clickAt(page, 4.5, 6);
  expect(await kinds(page)).toEqual(['arc', 'arc']);
  // Joined: two centres and two shared ends.
  expect(Object.keys((await getDoc(page)).sketch.points)).toHaveLength(4);

  // One undo per trim, and Esc goes back to Select.
  await page.keyboard.press('Control+z');
  expect(await kinds(page)).toEqual(['arc', 'circle']);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Select', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('a click away from any line trims nothing, and a line nothing crosses goes whole', async ({ page }) => {
  await page.keyboard.press('l');
  await clickAt(page, 2, 2);
  await clickAt(page, 9, 2);
  await page.keyboard.press('Escape');
  await page.keyboard.press('x');
  await clickAt(page, 5, 5);
  expect(await kinds(page)).toEqual(['line']);
  await clickAt(page, 5, 2);
  expect(await kinds(page)).toEqual([]);
});

test('extrudes only the overlap of two circles, and keeps it when a line is drawn across', async ({ page }) => {
  await twoCircles(page);
  await clickAt(page, 5.5, 6);
  // The lines run on past the area, so there is nothing to resize or delete.
  await expect(page.getByRole('group', { name: 'Selection' })).toHaveCount(0);
  await page.keyboard.press('Delete');
  expect(await kinds(page)).toEqual(['circle', 'circle']);

  await page.getByRole('button', { name: 'Extrude', exact: true }).click();
  await page.getByRole('group', { name: 'Build' }).getByRole('button', { name: 'OK' }).click();
  const [step] = (await getDoc(page)).steps;
  expect(step!.profiles).toHaveLength(1);
  expect(step!.profiles[0]!.key).toContain('[');

  await page.keyboard.press('l');
  await clickAt(page, 1, 6.5);
  await clickAt(page, 11, 6.5);
  await page.keyboard.press('Escape');
  await expect(page.locator('.step-row.bad')).toHaveCount(0);
});

test('offsets the overlap of two circles', async ({ page }) => {
  await twoCircles(page);
  await clickAt(page, 5.5, 6);
  await page.keyboard.press('o');
  await page.getByLabel('Distance').fill('0.25');
  await page.getByRole('button', { name: 'Inside' }).click();
  await page.getByRole('button', { name: 'Apply' }).click();
  expect(await kinds(page)).toEqual(['circle', 'circle', 'arc', 'arc']);
});

test('trims a rounded rectangle: the rest stays put', async ({ page }) => {
  await page.keyboard.press('r');
  await clickAt(page, 2, 2);
  await clickAt(page, 10, 8);
  await page.keyboard.press('s');
  await page.getByRole('button', { name: 'Fillet' }).click();
  await clickAt(page, 5, 5);
  const bar = page.getByRole('group', { name: 'Corners' });
  await bar.getByRole('textbox', { name: 'Radius' }).fill('1');
  await bar.getByRole('textbox', { name: 'Radius' }).press('Enter');

  await page.keyboard.press('l');
  await clickAt(page, 6, 1);
  await clickAt(page, 6, 9);
  await page.keyboard.press('Escape');
  await page.keyboard.press('x');
  // The bottom edge right of the line, up to the start of the rounding.
  await page.mouse.move(...(await at(page, 8, 2)));
  await expect.poll(async () => isRed(await colorAt(page, 8, 2))).toBe(true);
  await clickAt(page, 8, 2);
  // The corner it ran into is a plain arc now.
  expect((await kinds(page)).sort()).toEqual(['arc', 'line', 'line', 'line', 'line', 'line']);
  // The left half is still one area with its two round corners.
  await page.keyboard.press('s');
  await clickAt(page, 4, 5);
  await page.getByRole('button', { name: 'Extrude', exact: true }).click();
  await page.getByRole('group', { name: 'Build' }).getByRole('button', { name: 'OK' }).click();
  await expect(page.locator('.step-row.bad')).toHaveCount(0);
  expect((await getDoc(page)).steps).toHaveLength(1);
});

test('Fillet takes only the corners of the area clicked between crossing lines', async ({ page }) => {
  await page.keyboard.press('r');
  await clickAt(page, 2, 2);
  await clickAt(page, 10, 8);
  await page.keyboard.press('l');
  await clickAt(page, 6, 1);
  await clickAt(page, 6, 9);
  await page.keyboard.press('Escape');
  await page.keyboard.press('s');
  await page.getByRole('button', { name: 'Fillet' }).click();
  await clickAt(page, 4, 5);
  await expect(page.getByRole('group', { name: 'Corners' })).toContainText('2 corners');
});
