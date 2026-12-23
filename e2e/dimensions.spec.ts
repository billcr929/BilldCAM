import { expect, test, type Page } from '@playwright/test';
import { pickTool } from './ui';

// Dimensions, constraints and finished corners, used the way a person would.
// Clicks are given in inches on a 12" x 12" area from the origin.

let errors: string[] = [];

interface Doc {
  sketch: { points: Record<string, { x: number; y: number }>; curves: Record<string, { kind: string; r?: number }> };
  constraints: Record<string, { id: string; kind: string; value?: number | null; label?: [number, number] }>;
  fillets: { id: string; kind: string; size: number; into?: string; points: string[] }[];
}
interface Billd {
  fitView(...b: number[]): void;
  getDocument(): Doc;
  solverReady(): boolean;
}
type W = { billdcam: Billd };

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  await expect(page.getByTestId('view-2d')).toBeVisible();
  await page.waitForFunction(() => (window as unknown as W).billdcam.solverReady());
  await page.evaluate(() => (window as unknown as W).billdcam.fitView(0, 0, 12 * 25.4, 12 * 25.4));
});
test.afterEach(() => {
  expect(errors, 'errors in the page').toEqual([]);
});

const getDoc = (page: Page) => page.evaluate(() => (window as unknown as W).billdcam.getDocument());
const tool = pickTool;

async function at(page: Page, x: number, y: number): Promise<[number, number]> {
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const side = 12 * 25.4;
  const scale = Math.min((box.width - 80) / side, (box.height - 80) / side);
  return [box.x + box.width / 2 + (x * 25.4 - side / 2) * scale, box.y + box.height / 2 - (y * 25.4 - side / 2) * scale];
}
async function click(page: Page, x: number, y: number) {
  const [sx, sy] = await at(page, x, y);
  await page.mouse.move(sx, sy, { steps: 2 });
  await page.mouse.click(sx, sy);
}
async function drag(page: Page, from: [number, number], to: [number, number]) {
  await page.mouse.move(...(await at(page, ...from)));
  await page.mouse.down();
  await page.mouse.move(...(await at(page, ...to)), { steps: 5 });
  await page.mouse.up();
}
const inches = async (page: Page) => Object.values((await getDoc(page)).sketch.points).map((p) => [Number((p.x / 25.4).toFixed(4)), Number((p.y / 25.4).toFixed(4))]);

/** A 6 x 4 rectangle with its lower left corner at 2, 3. */
async function rectangle(page: Page) {
  await tool(page, 'Rectangle');
  await click(page, 2, 3);
  await click(page, 8, 7);
}

test('dimensions a rectangle, types new sizes, and it stays a rectangle', async ({ page }) => {
  await rectangle(page);
  await tool(page, 'Dimension');
  await click(page, 5, 3);
  await click(page, 5, 2);
  const size = page.getByRole('textbox', { name: 'Size' });
  await expect(size).toHaveValue('6.000');
  await size.fill('7 1/2');
  await size.press('Enter');
  expect(await inches(page)).toEqual([[2, 3], [9.5, 3], [9.5, 7], [2, 7]]);
  // Straight on to the next one.
  await click(page, 9.5, 5);
  await click(page, 10.5, 5);
  await size.fill('3');
  await size.press('Enter');
  expect(await inches(page)).toEqual([[2, 3], [9.5, 3], [9.5, 6], [2, 6]]);
  await page.keyboard.press('Escape');

  // Click a number to change it.
  await page.getByRole('button', { name: 'Dimension 7.500"' }).click();
  await size.fill('5');
  await size.press('Enter');
  expect(await inches(page)).toEqual([[2, 3], [7, 3], [7, 6], [2, 6]]);
  // Esc leaves it as it was.
  await page.getByRole('button', { name: 'Dimension 5.000"' }).click();
  await size.fill('0');
  await size.press('Enter');
  await expect(size).toHaveAttribute('aria-invalid', 'true');
  await size.fill('9');
  await size.press('Escape');
  await expect(page.getByRole('button', { name: 'Dimension 5.000"' })).toBeVisible();
  // The size boxes change the dimension too.
  await click(page, 4.5, 4.5);
  await page.getByRole('textbox', { name: 'W', exact: true }).fill('6');
  await page.getByRole('textbox', { name: 'W', exact: true }).press('Enter');
  await expect(page.getByRole('button', { name: 'Dimension 6.000"' })).toBeVisible();
});

test('moves a number by dragging it, without changing the size', async ({ page }) => {
  await rectangle(page);
  await tool(page, 'Dimension');
  await click(page, 5, 3);
  await click(page, 5, 2);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const before = await getDoc(page);
  await drag(page, [5, 2], [5, 1.25]);
  const after = await getDoc(page);
  const label = (d: Doc) => Object.values(d.constraints).find((c) => c.kind === 'distance')!.label!;
  expect((label(before)[1] - label(after)[1]) / 25.4).toBeCloseTo(0.75, 1);
  expect(after.sketch).toEqual(before.sketch);
});

test('circle, angle, and point to point; an extra one becomes a reference', async ({ page }) => {
  await tool(page, 'Circle');
  await click(page, 3, 9);
  await click(page, 4, 9);
  await tool(page, 'Line');
  await click(page, 6, 3);
  await click(page, 10, 3);
  await page.keyboard.press('Escape');
  await click(page, 6, 3);
  await click(page, 9, 6);
  await page.keyboard.press('Escape');
  await tool(page, 'Dimension');
  const size = page.getByRole('textbox', { name: 'Size' });

  await click(page, 3, 10);
  await click(page, 4.5, 10.5);
  await expect(size).toHaveValue('2.000');
  await size.fill('1.5');
  await size.press('Enter');
  expect(Object.values((await getDoc(page)).sketch.curves).find((c) => c.kind === 'circle')!.r! / 25.4).toBeCloseTo(0.75, 9);

  await click(page, 9, 3);
  await click(page, 8, 5);
  await click(page, 8.5, 4);
  await expect(size).toHaveValue('45.0');
  await size.fill('30');
  await size.press('Enter');
  await expect(page.getByRole('button', { name: 'Dimension 30.0°' })).toBeVisible();

  // The circle's centre from the origin: level, straight up, then the straight one, which is already set by those.
  for (const [x, y] of [[1.5, 10.6], [4.6, 5]] as const) {
    await click(page, 0, 0);
    await click(page, 3, 9);
    await click(page, x, y);
    await page.keyboard.press('Escape');
  }
  await click(page, 0, 0);
  await click(page, 3, 9);
  await click(page, 2.2, 3.9);
  const kinds = Object.values((await getDoc(page)).constraints).map((c) => [c.kind, c.value === null]);
  expect(kinds).toContainEqual(['distanceX', false]);
  expect(kinds).toContainEqual(['distanceY', false]);
  expect(kinds.at(-1)).toEqual(['distance', true]);
  await expect(page.getByRole('button', { name: /Dimension \(9\.487"\)/ })).toBeVisible();
});

test('constrains: pick a button then lines, or lines then a button', async ({ page }) => {
  await tool(page, 'Line');
  await click(page, 2, 2);
  await click(page, 8, 3);
  await page.keyboard.press('Escape');
  await click(page, 2, 6);
  await click(page, 7, 9);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  await tool(page, 'Constrain');
  const bar = page.getByRole('group', { name: 'Constrain' });
  await bar.getByRole('button', { name: 'Horizontal' }).click();
  await click(page, 5, 2.5);
  const ys = (await inches(page)).slice(0, 2).map((p) => p[1]);
  expect(ys[0]).toBeCloseTo(ys[1]!, 6);
  await page.keyboard.press('Escape');

  // Now the lines first. A button that can't go on them is off.
  await click(page, 4.5, 7.5);
  await click(page, 5, ys[0]!);
  await expect(bar.getByRole('button', { name: 'Concentric' })).toBeDisabled();
  await bar.getByRole('button', { name: 'Parallel' }).click();
  const doc = await getDoc(page);
  expect(Object.values(doc.constraints).map((c) => c.kind)).toEqual(['horizontal', 'parallel']);
  const p = await inches(page);
  expect(p[2]![1]).toBeCloseTo(p[3]![1]!, 5);

  // Click a mark and delete it.
  await page.getByRole('button', { name: 'Parallel constraint' }).first().click();
  await page.getByRole('button', { name: 'Delete constraint' }).click();
  expect(Object.values((await getDoc(page)).constraints).map((c) => c.kind)).toEqual(['horizontal']);
  await page.keyboard.press('Control+z');
  expect(Object.keys((await getDoc(page)).constraints)).toHaveLength(2);
});

test('rounds four corners at once, then changes the radius and the type', async ({ page }) => {
  await rectangle(page);
  await tool(page, 'Fillet');
  await click(page, 5, 5); // the area: all its corners
  const bar = page.getByRole('group', { name: 'Corners' });
  await expect(bar).toContainText('4 corners');
  await bar.getByRole('textbox', { name: 'Radius' }).fill('3');
  await expect(bar).toContainText('Too big');
  await expect(bar.getByRole('button', { name: 'Apply' })).toBeDisabled();
  await bar.getByRole('textbox', { name: 'Radius' }).fill('0.5');
  await bar.getByRole('textbox', { name: 'Radius' }).press('Enter');
  expect((await getDoc(page)).fillets).toMatchObject([{ kind: 'fillet', size: 12.7 }]);

  // Click a rounded corner to change it.
  await click(page, 2.146, 3.146);
  await expect(bar.getByRole('textbox', { name: 'Radius' })).toHaveValue('0.500');
  await bar.getByRole('button', { name: 'T-bone' }).click();
  await bar.getByRole('textbox', { name: 'Bit diameter' }).fill('1/4');
  await bar.getByRole('button', { name: 'Short side' }).click();
  await click(page, 8, 7); // take one corner off
  await expect(bar).toContainText('3 corners');
  await bar.getByRole('button', { name: 'Apply' }).click();
  const doc = await getDoc(page);
  expect(doc.fillets).toMatchObject([{ kind: 'tbone', size: 3.175, into: 'short' }]);
  expect(doc.fillets[0]!.points).toHaveLength(3);

  await page.getByRole('button', { name: 'Corners 3 × ⌀ 0.250"' }).click();
  await bar.getByRole('button', { name: 'Remove' }).click();
  expect((await getDoc(page)).fillets).toEqual([]);
});

test('picks corners one by one, by line, and with a box', async ({ page }) => {
  await rectangle(page);
  await tool(page, 'Fillet');
  const bar = page.getByRole('group', { name: 'Corners' });
  await click(page, 2, 3);
  await expect(bar).toContainText('1 corner');
  await click(page, 8, 5); // the right side: both its ends
  await expect(bar).toContainText('3 corners');
  await click(page, 2, 3);
  await expect(bar).toContainText('2 corners');
  await drag(page, [1, 2], [9, 8]);
  await expect(bar).toContainText('4 corners');
  await bar.getByRole('button', { name: 'Dog bone' }).click();
  await bar.getByRole('button', { name: 'Apply' }).click();
  expect((await getDoc(page)).fillets).toMatchObject([{ kind: 'dogbone', size: 3.175 }]);
});

test('stock setup and Dimension don’t both take the clicks', async ({ page }) => {
  const setup = page.getByRole('group', { name: 'Stock setup' });
  await rectangle(page);
  await tool(page, 'Dimension');
  await page.getByRole('button', { name: 'Set up', exact: true }).click();
  await expect(setup).toBeVisible();
  // The toolbar is gone, and a tool's key does nothing until setup is closed.
  await expect(page.getByRole('toolbar')).toHaveCount(0);
  await setup.getByRole('button', { name: 'Pick shape' }).click();
  await page.getByTestId('view-2d').focus();
  await page.keyboard.press('d');
  await expect(page.getByRole('status')).toHaveText('Stock setup is still open');
  await expect(setup.getByRole('button', { name: 'Pick shape' })).toHaveAttribute('aria-pressed', 'true');
  await setup.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('toolbar').getByRole('button', { name: 'Dimension', exact: true })).toHaveAttribute('aria-pressed', 'false');
});

test('sizes and corners follow a variable, on every copy of a pattern', async ({ page }) => {
  await page.getByRole('button', { name: 'Add variable' }).click();
  await page.keyboard.type('w = 2');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await tool(page, 'Rectangle');
  await click(page, 1, 3);
  await click(page, 2.5, 4.5);
  await tool(page, 'Dimension');
  await click(page, 1.75, 3);
  await click(page, 1.75, 2.5);
  const size = page.getByRole('textbox', { name: 'Size' });
  await size.fill('nope');
  await size.press('Enter');
  await expect(page.getByRole('status')).toHaveText('No value called nope');
  await size.fill('w');
  await size.press('Enter');
  await expect(page.getByRole('button', { name: 'Dimension 2.000"' })).toBeVisible();

  await page.getByTestId('view-2d').focus();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await click(page, 2, 4);
  await tool(page, 'Pattern');
  const bar = page.getByRole('group', { name: 'Pattern' });
  await bar.getByLabel('Columns').fill('3');
  await bar.getByLabel('Column spacing').fill('w * 1.5');
  await bar.getByLabel('Rows').fill('1');
  await bar.getByRole('button', { name: 'OK' }).click();

  // The corners picked on a copy are the original's too.
  await tool(page, 'Fillet');
  const corners = page.getByRole('group', { name: 'Corners' });
  await corners.getByLabel('Radius').fill('w / 10');
  await click(page, 5, 4);
  await expect(corners).toContainText('4 corners');
  await corners.getByRole('button', { name: 'Apply' }).click();
  expect((await getDoc(page)).fillets[0]!.points).toHaveLength(12);

  await page.getByLabel('w', { exact: true }).first().fill('2.5');
  await page.getByLabel('w', { exact: true }).first().press('Enter');
  await expect(page.getByRole('button', { name: 'Dimension 2.500"' })).toBeVisible();
  const doc = await getDoc(page);
  expect(doc.fillets[0]!.size / 25.4).toBeCloseTo(0.25, 6);
  const xs = Object.values(doc.sketch.points).map((p) => p.x / 25.4);
  expect(Math.max(...xs)).toBeCloseTo(1 + 2 * 3.75 + 2.5, 6);
});
