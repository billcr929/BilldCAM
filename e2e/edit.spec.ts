import { expect, test, type Page } from '@playwright/test';

// Typed sizes, moving, reshaping and exact transforms.

let errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  await expect(page.getByTestId('view-2d')).toBeVisible();
  // The tests click in inches on a 12" x 12" area from the origin.
  await page.evaluate(() => (window as unknown as { billdcam: { fitView(...b: number[]): void } }).billdcam.fitView(0, 0, 12 * 25.4, 12 * 25.4));
});

test.afterEach(() => {
  expect(errors, 'errors in the page').toEqual([]);
});

interface Doc {
  sketch: { points: Record<string, { x: number; y: number }>; curves: Record<string, { kind: string; r?: number }> };
}
const getDoc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): Doc } }).billdcam.getDocument());
const inches = (doc: Doc) =>
  Object.values(doc.sketch.points)
    .map((p) => [Number((p.x / 25.4).toFixed(4)), Number((p.y / 25.4).toFixed(4))])
    .sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!);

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
async function dragFrom(page: Page, from: [number, number], to: [number, number]) {
  const [x0, y0] = await at(page, ...from);
  const [x1, y1] = await at(page, ...to);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 8 });
  await page.mouse.up();
}

test('types a rectangle size after the first click', async ({ page }) => {
  await page.keyboard.press('r');
  await clickAt(page, 1, 1);
  await page.mouse.move(...(await at(page, 3, 3)));
  await page.keyboard.type('4'); // jumps into Width
  await page.getByLabel('Height').fill('2 1/2');
  await page.getByLabel('Height').press('Enter');
  expect(inches(await getDoc(page))).toEqual([
    [1, 1],
    [1, 3.5],
    [5, 1],
    [5, 3.5],
  ]);
});

test('types a line length and angle, and keeps the chain going', async ({ page }) => {
  await page.keyboard.press('l');
  await clickAt(page, 2, 2);
  await page.getByRole('main').getByLabel('Length').fill('3');
  await page.getByLabel('Angle').fill('90');
  await page.getByLabel('Angle').press('Enter');
  await page.getByRole('main').getByLabel('Length').fill('2');
  await page.getByLabel('Angle').fill('0');
  await page.getByRole('main').getByLabel('Length').press('Enter');
  const doc = await getDoc(page);
  expect(inches(doc)).toEqual([
    [2, 2],
    [2, 5],
    [4, 5],
  ]);
  expect(Object.keys(doc.sketch.curves)).toHaveLength(2);
});

test('types a circle diameter in mm while the job is in inches', async ({ page }) => {
  await page.keyboard.press('c');
  await clickAt(page, 6, 6);
  await page.getByLabel('Diameter').fill('50mm');
  await page.getByLabel('Diameter').press('Enter');
  const c = Object.values((await getDoc(page)).sketch.curves)[0]!;
  expect(c.r).toBeCloseTo(25, 9);
});

test('drags a shape to move it, then drags a corner', async ({ page }) => {
  await page.keyboard.press('r');
  await clickAt(page, 1, 1);
  await clickAt(page, 3, 2);
  await page.keyboard.press('Escape');
  // Grab the bottom edge and move the whole rectangle? Only the edge is picked, so select all first.
  await page.keyboard.press('Control+a');
  await dragFrom(page, [2, 1], [4, 3]);
  expect(inches(await getDoc(page))).toEqual([
    [3, 3],
    [3, 4],
    [5, 3],
    [5, 4],
  ]);
  // Drag the top-right corner out.
  await dragFrom(page, [5, 4], [6, 5]);
  expect(inches(await getDoc(page))).toContainEqual([6, 5]);
  await page.keyboard.press('Control+z');
  expect(inches(await getDoc(page))).toContainEqual([5, 4]);
});

test('moves, rotates, scales and flips exactly from the selection bar', async ({ page }) => {
  await page.keyboard.press('r');
  await clickAt(page, 1, 1);
  await clickAt(page, 3, 2);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+a');
  await expect(page.getByRole('group', { name: 'Selection' })).toContainText('4 selected');

  await page.getByLabel('Move X').fill('1');
  await page.getByLabel('Move Y').fill('1/2');
  await page.getByLabel('Move Y').press('Enter');
  expect(inches(await getDoc(page))[0]).toEqual([2, 1.5]);

  await page.getByLabel('Rotate').fill('90');
  await page.getByLabel('Rotate').press('Enter');
  // 2 x 1 box centred at (3, 2) turned on end: 1 wide, 2 tall.
  expect(inches(await getDoc(page))).toEqual([
    [2.5, 1],
    [2.5, 3],
    [3.5, 1],
    [3.5, 3],
  ]);

  await page.getByLabel('Scale').fill('200');
  await page.getByLabel('Scale').press('Enter');
  expect(inches(await getDoc(page))[0]).toEqual([2, 0]);

  await page.getByRole('button', { name: 'Flip H' }).click();
  expect(inches(await getDoc(page))[0]).toEqual([2, 0]);
});

test('shows a circle diameter and changes it from the selection bar', async ({ page }) => {
  await page.keyboard.press('c');
  await clickAt(page, 4, 4);
  await clickAt(page, 5, 4);
  await page.keyboard.press('Escape');
  await clickAt(page, 5, 4);
  const dia = page.getByRole('group', { name: 'Selection' }).getByLabel('Diameter');
  await expect(dia).toHaveValue('2.000');
  await dia.fill('3');
  await dia.press('Enter');
  const doc = await getDoc(page);
  expect(Object.values(doc.sketch.curves)[0]!.r! / 25.4).toBeCloseTo(1.5);
  expect(inches(doc)).toEqual([[4, 4]]);
});

test('drags a circle edge to size it', async ({ page }) => {
  await page.keyboard.press('c');
  await clickAt(page, 4, 4);
  await clickAt(page, 5, 4);
  await page.keyboard.press('Escape');
  await dragFrom(page, [5, 4], [6, 4]);
  const doc = await getDoc(page);
  expect(Object.values(doc.sketch.curves)[0]!.r! / 25.4).toBeCloseTo(2);
  expect(inches(doc)).toEqual([[4, 4]]);
});

test('drags the selection handles to stretch and scale', async ({ page }) => {
  await page.keyboard.press('r');
  await clickAt(page, 1, 1);
  await clickAt(page, 3, 2);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+a');
  await expect(page.getByRole('group', { name: 'Selection' }).getByLabel('W')).toHaveValue('2.000');
  // Right-side handle sits just outside the box's right edge, halfway up.
  const [x, y] = await at(page, 3, 1.5);
  await page.mouse.move(x + 9, y);
  await page.mouse.down();
  const [x2] = await at(page, 5, 1.5);
  await page.mouse.move(x2 + 9, y, { steps: 8 });
  await page.mouse.up();
  expect(inches(await getDoc(page))).toEqual([
    [1, 1],
    [1, 2],
    [5, 2],
    [5, 1],
  ].sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]!));
  await expect(page.getByRole('group', { name: 'Selection' }).getByLabel('W')).toHaveValue('4.000');
  // Typing a height stretches about the middle.
  const h = page.getByRole('group', { name: 'Selection' }).getByLabel('H', { exact: true });
  await h.fill('3');
  await h.press('Enter');
  expect(inches(await getDoc(page))[0]).toEqual([1, 0]);
});

test('types a size before clicking: the shape starts at the origin', async ({ page }) => {
  await page.keyboard.press('c');
  await page.keyboard.type('2'); // jumps into Diameter
  await page.getByLabel('Diameter').press('Enter');
  let doc = await getDoc(page);
  expect(Object.values(doc.sketch.curves)[0]!.r! / 25.4).toBeCloseTo(1);
  expect(inches(doc)).toEqual([[0, 0]]);

  await page.keyboard.press('r');
  await page.getByRole('main').getByLabel('Width').fill('3');
  await page.getByLabel('Height').fill('2');
  await page.getByLabel('Height').press('Enter');
  doc = await getDoc(page);
  // The rectangle's corner joins the circle's centre point at the origin.
  expect(inches(doc)).toEqual([
    [0, 0],
    [0, 2],
    [3, 0],
    [3, 2],
  ]);
});
