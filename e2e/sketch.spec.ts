import { expect, test, type Page } from '@playwright/test';
import { pickTool } from './ui';

// Drawing tests. Each test shows a 12" x 12" area from the origin, so
// inches are turned into screen positions with the same fit the app uses.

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
  sketch: { points: Record<string, { x: number; y: number }>; curves: Record<string, { kind: string; r?: number; layerId: string }> };
}

const getDoc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): Doc } }).billdcam.getDocument());

/** Screen position of a point given in inches, for the home view. */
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

test('draws a rectangle on the grid, then undoes it', async ({ page }) => {
  await page.getByTitle('Rectangle (R)').click();
  await clickAt(page, 1, 1);
  await clickAt(page, 5, 3);
  const doc = await getDoc(page);
  const pts = Object.values(doc.sketch.points).map((p) => [p.x / 25.4, p.y / 25.4]);
  expect(pts).toHaveLength(4);
  for (const [x, y] of pts) {
    expect([1, 5]).toContainEqual(Number(x!.toFixed(6)));
    expect([1, 3]).toContainEqual(Number(y!.toFixed(6)));
  }
  await page.keyboard.press('Control+z');
  expect(Object.keys((await getDoc(page)).sketch.curves)).toHaveLength(0);
});

test('draws a closed chain of lines that share their corners', async ({ page }) => {
  await page.keyboard.press('l');
  await expect(page.getByRole('button', { name: 'Line' })).toHaveAttribute('aria-pressed', 'true');
  await clickAt(page, 1, 1);
  await clickAt(page, 4, 1);
  await clickAt(page, 4, 4);
  await clickAt(page, 1, 1); // back on the start: closes and ends the chain
  await clickAt(page, 8, 8); // starts a new chain, adds nothing yet
  const doc = await getDoc(page);
  expect(Object.keys(doc.sketch.curves)).toHaveLength(3);
  expect(Object.keys(doc.sketch.points)).toHaveLength(3);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Select' })).toHaveAttribute('aria-pressed', 'true');
});

test('draws concentric circles that share a centre', async ({ page }) => {
  await page.keyboard.press('c');
  await clickAt(page, 6, 6);
  await clickAt(page, 8, 6);
  await clickAt(page, 6, 6); // snaps to the first circle's centre
  await clickAt(page, 7.5, 6);
  const doc = await getDoc(page);
  const radii = Object.values(doc.sketch.curves).map((c) => c.r! / 25.4);
  expect(radii[0]).toBeCloseTo(2, 6);
  expect(radii[1]).toBeCloseTo(1.5, 6);
  expect(Object.keys(doc.sketch.points)).toHaveLength(1);
});

test('draws an arc and a polygon', async ({ page }) => {
  await page.getByRole('button', { name: 'Arc' }).click();
  await clickAt(page, 2, 2);
  await clickAt(page, 6, 2);
  await clickAt(page, 4, 4);
  await page.getByRole('button', { name: 'Polygon' }).click();
  await page.getByRole('textbox', { name: 'Sides' }).fill('8');
  await clickAt(page, 9, 9);
  await clickAt(page, 10, 9);
  const doc = await getDoc(page);
  const kinds = Object.values(doc.sketch.curves).map((c) => c.kind);
  expect(kinds.filter((k) => k === 'arc')).toHaveLength(1);
  expect(kinds.filter((k) => k === 'line')).toHaveLength(8);
});

test('selects by click, Shift-click and box, then deletes', async ({ page }) => {
  await page.keyboard.press('r');
  await clickAt(page, 1, 1);
  await clickAt(page, 3, 3);
  await page.keyboard.press('c');
  await clickAt(page, 8, 8);
  await clickAt(page, 9, 8);
  await page.keyboard.press('Escape');

  // Click the rectangle's bottom edge, Shift-click the circle, delete both.
  await clickAt(page, 2, 1);
  const [cx, cy] = await at(page, 9, 8);
  await page.keyboard.down('Shift');
  await page.mouse.click(cx, cy);
  await page.keyboard.up('Shift');
  await page.keyboard.press('Delete');
  let doc = await getDoc(page);
  expect(Object.keys(doc.sketch.curves)).toHaveLength(3);

  // Box from left to right around the rest of the rectangle picks it all.
  const [x0, y0] = await at(page, 0.5, 3.5);
  const [x1, y1] = await at(page, 3.5, 0.5);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.press('Delete');
  doc = await getDoc(page);
  expect(Object.keys(doc.sketch.curves)).toHaveLength(0);
  expect(Object.keys(doc.sketch.points)).toHaveLength(0);
});

test('will not draw on a locked layer', async ({ page }) => {
  const row = page.getByTestId('layer-L1');
  await row.hover();
  await row.getByRole('button', { name: 'Lock Layer 1' }).click();
  await page.keyboard.press('r');
  await expect(page.getByRole('status')).toContainText('Layer 1 is locked');
  await expect(page.getByRole('button', { name: 'Select' })).toHaveAttribute('aria-pressed', 'true');
});

test('shows the sketch in 3D', async ({ page }) => {
  await page.keyboard.press('c');
  await clickAt(page, 6, 6);
  await clickAt(page, 8, 6);
  await page.getByRole('button', { name: '3D', exact: true }).click();
  await expect(page.getByTestId('view-3d')).toBeVisible();
});

test('clicks areas, double-clicks a chain, Alt-clicks a shape to take what is inside', async ({ page }) => {
  // The coaster: a 4" circle with a 3 1/4" circle inside, and a square off to the side.
  await page.keyboard.press('c');
  await clickAt(page, 4, 6);
  await page.getByLabel('Diameter').fill('4');
  await page.getByLabel('Diameter').press('Enter');
  await clickAt(page, 4, 6);
  await page.getByLabel('Diameter').fill('3 1/4');
  await page.getByLabel('Diameter').press('Enter');
  await page.keyboard.press('r');
  await clickAt(page, 8, 8);
  await clickAt(page, 10, 10);
  await page.keyboard.press('Escape');

  // Click in the ring: one area, its outline is the big circle.
  await clickAt(page, 4, 7.9);
  await expect(page.getByRole('group', { name: 'Selection' })).toContainText('1 selected');
  // Click in the middle: the inner disc.
  await clickAt(page, 4, 6);
  await expect(page.getByRole('group', { name: 'Selection' })).toContainText('1 selected');

  // Double-click the square's edge: its whole chain of four lines.
  const [sx, sy] = await at(page, 9, 8);
  await page.mouse.dblclick(sx, sy);
  await expect(page.getByRole('group', { name: 'Selection' })).toContainText('4 selected');
  // Alt-click the outer circle: it and the circle inside, not the square.
  const [x, y] = await at(page, 6, 6);
  await page.keyboard.down('Alt');
  await page.mouse.click(x, y);
  await page.keyboard.up('Alt');
  await expect(page.getByRole('group', { name: 'Selection' })).toContainText('2 selected');
  await page.keyboard.press('Delete');
  const doc = await getDoc(page);
  expect(Object.values(doc.sketch.curves).map((c) => c.kind)).toEqual(['line', 'line', 'line', 'line']);
});

test('offsets a circle inward, the coaster wall', async ({ page }) => {
  await page.keyboard.press('c');
  await clickAt(page, 4, 6);
  await page.getByLabel('Diameter').fill('4');
  await page.getByLabel('Diameter').press('Enter');
  await page.keyboard.press('Escape');
  await clickAt(page, 6, 6);
  await page.getByRole('button', { name: 'Offset' }).click();
  await page.getByLabel('Distance').fill('0.375');
  await page.getByRole('button', { name: 'Inside' }).click();
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByRole('group', { name: 'Offset' })).toHaveCount(0);
  const radii = Object.values((await getDoc(page)).sketch.curves).map((c) => c.r! / 25.4);
  expect(radii[0]).toBeCloseTo(2, 9);
  expect(radii[1]).toBeCloseTo(1.625, 9);
});

test('offsets a rectangle outward with round corners, as one undo step', async ({ page }) => {
  await page.keyboard.press('r');
  await clickAt(page, 2, 2);
  await clickAt(page, 6, 4);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('o');
  await page.getByLabel('Distance').fill('1/2');
  await page.getByLabel('Distance').press('Enter');
  let kinds = Object.values((await getDoc(page)).sketch.curves).map((c) => c.kind);
  expect(kinds.filter((k) => k === 'arc')).toHaveLength(4);
  expect(kinds).toHaveLength(12);
  await page.keyboard.press('Control+z');
  kinds = Object.values((await getDoc(page)).sketch.curves).map((c) => c.kind);
  expect(kinds).toHaveLength(4);
});

test('draws a smooth curve through clicks and closes it on its start', async ({ page }) => {
  await pickTool(page, 'Curve');
  await clickAt(page, 2, 2);
  await clickAt(page, 5, 3);
  await clickAt(page, 4, 6);
  await clickAt(page, 1, 5);
  await clickAt(page, 2, 2); // back on the start
  let doc = await getDoc(page);
  expect(Object.values(doc.sketch.curves).map((c) => c.kind)).toEqual(['bezier', 'bezier', 'bezier', 'bezier']);
  // An open curve, finished with Enter.
  await clickAt(page, 8, 2);
  await clickAt(page, 9, 4);
  await clickAt(page, 10, 2);
  await page.keyboard.press('Enter');
  doc = await getDoc(page);
  expect(Object.keys(doc.sketch.curves)).toHaveLength(6);
  // Click inside the closed one: it is an area.
  await page.keyboard.press('Escape');
  await clickAt(page, 3, 4);
  await expect(page.getByRole('group', { name: 'Selection' })).toContainText('1 selected');
});

test('imports an SVG onto its own layer', async ({ page }) => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="3in" height="2in" viewBox="0 0 3 2"><rect x="0.5" y="0.5" width="2" height="1"/><circle cx="1.5" cy="1" r="0.25"/></svg>';
  await page.getByTestId('import-file').setInputFiles({ name: 'sign.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(svg) });
  await expect(page.getByRole('status')).toContainText('Imported 2 shapes from sign.svg');
  await expect(page.getByText('sign.svg', { exact: true })).toBeVisible();
  const doc = await getDoc(page);
  expect(Object.values(doc.sketch.curves).map((c) => c.kind).sort()).toEqual(['circle', 'line', 'line', 'line', 'line']);
  await page.keyboard.press('Control+z');
  await expect(page.getByText('sign.svg', { exact: true })).toHaveCount(0);
});

test('right-click menu selects inside and deletes', async ({ page }) => {
  await page.keyboard.press('c');
  await clickAt(page, 4, 6);
  await page.getByLabel('Diameter').fill('4');
  await page.getByLabel('Diameter').press('Enter');
  await clickAt(page, 4, 6);
  await page.getByLabel('Diameter').fill('2');
  await page.getByLabel('Diameter').press('Enter');
  await page.keyboard.press('Escape');
  const [x, y] = await at(page, 6, 6);
  await page.mouse.click(x, y, { button: 'right' });
  await page.getByRole('menuitem', { name: /Select inside/ }).click();
  await expect(page.getByRole('group', { name: 'Selection' })).toContainText('2 selected');
  await page.mouse.click(x, y, { button: 'right' });
  await page.getByRole('menuitem', { name: /Delete/ }).click();
  expect(Object.keys((await getDoc(page)).sketch.curves)).toHaveLength(0);
});

test('snaps to the origin', async ({ page }) => {
  await page.keyboard.press('l');
  // Just off the origin, between grid lines: it lands exactly on 0,0.
  await clickAt(page, 0.04, 0.03);
  await clickAt(page, 3, 0);
  await page.keyboard.press('Escape');
  const pts = Object.values((await getDoc(page)).sketch.points);
  expect(pts).toContainEqual(expect.objectContaining({ x: 0, y: 0 }));
});

test('opens Offset with nothing picked, picks a shape, then drags the distance', async ({ page }) => {
  await page.keyboard.press('c');
  await clickAt(page, 4, 6);
  await page.getByLabel('Diameter').fill('4');
  await page.getByLabel('Diameter').press('Enter');
  await page.keyboard.press('Escape');
  await page.keyboard.press('o');
  await expect(page.getByRole('group', { name: 'Offset' })).toContainText('No shapes selected');
  await clickAt(page, 6, 6);
  await expect(page.getByRole('group', { name: 'Offset' })).not.toContainText('No shapes selected');
  // Drag from the circle inward to 1/2" inside: snaps to the grid.
  const [x0, y0] = await at(page, 6, 6);
  const [x1, y1] = await at(page, 5.5, 6);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move((x0 + x1) / 2, y0, { steps: 4 });
  await page.mouse.move(x1, y1, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByLabel('Distance')).toHaveValue('0.500');
  await expect(page.getByRole('button', { name: 'Inside' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Apply' }).click();
  const radii = Object.values((await getDoc(page)).sketch.curves).map((c) => c.r! / 25.4);
  expect(radii[1]).toBeCloseTo(1.5, 9);
});
