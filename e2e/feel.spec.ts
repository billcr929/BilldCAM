import { expect, test, type Page } from '@playwright/test';
import { openSetup, setup } from './ui';

// The small things that make drawing flow: keys go where a person expects,
// undo and Esc step back one thing at a time. Clicks are in inches on a
// 12" x 12" area from the origin.

interface Doc {
  sketch: { points: Record<string, { x: number; y: number }>; curves: Record<string, { kind: string; r?: number }> };
  constraints: Record<string, { kind: string; value?: number | null }>;
  fillets: { size: number; points: string[] }[];
  toolpaths: { op: string; cutDepth?: number }[];
}
type W = { billdcam: { fitView(...b: number[]): void; getDocument(): Doc; solverReady(): boolean } };

let errors: string[] = [];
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
const curves = async (page: Page) => Object.values((await getDoc(page)).sketch.curves).length;
const corners = async (page: Page) => Object.values((await getDoc(page)).sketch.points).map((p) => [Number((p.x / 25.4).toFixed(3)) + 0, Number((p.y / 25.4).toFixed(3)) + 0]);
const canvas = (page: Page) => page.getByTestId('view-2d');
const box = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });

async function at(page: Page, x: number, y: number): Promise<[number, number]> {
  const b = (await canvas(page).boundingBox())!;
  const side = 12 * 25.4;
  const scale = Math.min((b.width - 80) / side, (b.height - 80) / side);
  return [b.x + b.width / 2 + (x * 25.4 - side / 2) * scale, b.y + b.height / 2 - (y * 25.4 - side / 2) * scale];
}
async function click(page: Page, x: number, y: number, options: { button?: 'right' } = {}) {
  const [sx, sy] = await at(page, x, y);
  await page.mouse.move(sx, sy, { steps: 2 });
  await page.mouse.click(sx, sy, options);
}
async function rectangle(page: Page) {
  await page.keyboard.press('r');
  await click(page, 2, 3);
  await click(page, 8, 7);
  await page.keyboard.press('Escape');
}

test('undo while drawing takes back one step and carries on from there', async ({ page }) => {
  await page.keyboard.press('l');
  await click(page, 1, 1);
  await click(page, 5, 1);
  await click(page, 5, 4);
  await page.keyboard.press('Control+z');
  // The next line starts where the chain now ends, and still closes on its start.
  await click(page, 5, 6);
  expect(await corners(page)).toEqual([[1, 1], [5, 1], [5, 6]]);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+y');
  await click(page, 1, 1);
  expect(await curves(page)).toBe(3);
  expect(await corners(page)).toHaveLength(3);
  await page.keyboard.press('Escape');

  // Part way through a rectangle it takes back the click, not the lines.
  await page.keyboard.press('r');
  await click(page, 7, 7);
  await page.keyboard.press('Control+z');
  expect(await curves(page)).toBe(3);
  await click(page, 8, 8);
  expect(await curves(page)).toBe(3);
  await click(page, 10, 10);
  expect(await curves(page)).toBe(7);
});

test('Tab goes round the size boxes', async ({ page }) => {
  await page.keyboard.press('r');
  await click(page, 1, 1);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('group', { name: 'Sizes' }).getByLabel('Width')).toBeFocused();
  await page.keyboard.type('4');
  await page.keyboard.press('Tab');
  await page.keyboard.type('3');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('group', { name: 'Sizes' }).getByLabel('Width')).toBeFocused();
  await page.keyboard.type('5');
  await page.keyboard.press('Enter');
  expect(await corners(page)).toEqual([[1, 1], [6, 1], [6, 4], [1, 4]]);
});

test('sizes typed while drawing stay as dimensions', async ({ page }) => {
  const sizes = async () => Object.values((await getDoc(page)).constraints).flatMap((c) => (typeof c.value === 'number' ? [Number((c.value / 25.4).toFixed(6))] : []));
  // Enter in the box and a click both finish the shape; only what was typed is kept.
  await page.keyboard.press('r');
  await click(page, 1, 4);
  await page.keyboard.type('6');
  await page.keyboard.press('Tab');
  await page.keyboard.type('0.75');
  await page.keyboard.press('Enter');
  expect(await sizes()).toEqual([6, 0.75]);
  await click(page, 1, 7);
  await page.keyboard.type('5');
  await click(page, 3, 9);
  expect(await sizes()).toEqual([6, 0.75, 5]);
  await page.keyboard.press('Control+z');
  expect(await sizes()).toEqual([6, 0.75]);
  expect(await curves(page)).toBe(4);
  // Nothing typed, nothing kept.
  await click(page, 1, 7);
  await click(page, 3, 9);
  expect(await sizes()).toEqual([6, 0.75]);
  await page.keyboard.press('Escape');

  // Dragging an edge moves the dado; the typed height stays.
  const [x, y] = await at(page, 4, 4.75);
  const [, to] = await at(page, 4, 5.25);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, to, { steps: 4 });
  await page.mouse.up();
  const ys = (await corners(page)).slice(0, 4).map((p) => p[1]!);
  expect(Math.max(...ys)).toBeCloseTo(5.25, 2);
  expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(0.75, 3);
});

test('Esc drops a drag, then what is picked', async ({ page }) => {
  await rectangle(page);
  await click(page, 5, 3);
  await expect(page.getByText('1 selected')).toBeVisible();
  await page.mouse.move(...(await at(page, 5, 3)));
  await page.mouse.down();
  await page.mouse.move(...(await at(page, 5, 1)), { steps: 4 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await corners(page)).toEqual([[2, 3], [8, 3], [8, 7], [2, 7]]);
  await expect(page.getByText('1 selected')).toBeVisible();
  // The menu closes first.
  await click(page, 5, 3, { button: 'right' });
  await page.keyboard.press('Escape');
  await expect(page.locator('.ctx-menu')).toHaveCount(0);
  await expect(page.getByText('1 selected')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('1 selected')).toHaveCount(0);
});

test('Enter in a size box sets it once and gives the keys back', async ({ page }) => {
  await page.keyboard.press('c');
  await click(page, 5, 5);
  await click(page, 6, 5);
  await page.keyboard.press('Escape');
  await click(page, 6, 5);
  await box(page, 'Diameter').click();
  await page.keyboard.type('3');
  await page.keyboard.press('Enter');
  await expect(canvas(page)).toBeFocused();
  await expect(box(page, 'Diameter')).toHaveValue('3.000');
  // One step to undo, and Esc in the box changes nothing.
  await box(page, 'Diameter').click();
  await page.keyboard.type('9');
  await page.keyboard.press('Escape');
  await expect(box(page, 'Diameter')).toHaveValue('3.000');
  await page.keyboard.press('Control+z');
  await expect(box(page, 'Diameter')).toHaveValue('2.000');
  // A size that can't be read stays in reach.
  await box(page, 'Move X').fill('abc');
  await box(page, 'Move X').press('Enter');
  await expect(box(page, 'Move X')).toBeFocused();
  await box(page, 'Move X').fill('1');
  await box(page, 'Move X').press('Enter');
  await page.keyboard.press('r');
  await expect(page.getByRole('toolbar').getByRole('button', { name: 'Rectangle' })).toHaveAttribute('aria-pressed', 'true');
});

test('numbers and Enter reach the open bar after clicks in the drawing', async ({ page }) => {
  await rectangle(page);
  await page.keyboard.press('f');
  for (const [x, y] of [[2, 3], [8, 3], [8, 7], [2, 7]] as const) await click(page, x, y);
  await page.keyboard.type('0.75');
  await expect(box(page, 'Radius')).toHaveValue('0.75');
  await page.keyboard.press('Enter');
  const { fillets } = await getDoc(page);
  expect(fillets).toHaveLength(1);
  expect(fillets[0]!.points).toHaveLength(4);
  expect(fillets[0]!.size).toBeCloseTo(0.75 * 25.4);

  // Enter alone applies what the bar shows.
  await page.keyboard.press('Escape');
  await page.getByRole('toolbar').getByRole('button', { name: 'Extrude', exact: true }).click();
  await click(page, 5, 5);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('group', { name: 'Build' })).toHaveCount(0);
  await expect(page.getByText('Extrude1')).toBeVisible();
});

test('one line is enough to offset its shape', async ({ page }) => {
  await rectangle(page);
  await click(page, 5, 3);
  await page.keyboard.press('o');
  await page.keyboard.type('0.5');
  await page.keyboard.press('Enter');
  expect(await curves(page)).toBeGreaterThanOrEqual(8);
  await page.keyboard.press('Escape');
  // Picked while the bar is open, too; Shift-click takes the whole shape away again.
  const before = await curves(page);
  await page.keyboard.press('o');
  await click(page, 5, 7);
  await page.keyboard.down('Shift');
  await click(page, 8, 5);
  await page.keyboard.up('Shift');
  await expect(page.getByText('No shapes selected')).toBeVisible();
  expect(await curves(page)).toBe(before);
});

test('a menu opened low in the view fits in it', async ({ page }) => {
  await rectangle(page);
  await page.evaluate(() => (window as unknown as W).billdcam.fitView(0, 3 * 25.4, 12 * 25.4, 15 * 25.4));
  const b = (await canvas(page).boundingBox())!;
  await click(page, 5, 0.1, { button: 'right' });
  const menu = (await page.locator('.ctx-menu').boundingBox())!;
  expect(menu.y).toBeGreaterThanOrEqual(b.y);
  expect(menu.y + menu.height).toBeLessThanOrEqual(b.y + b.height);
});

test('double-click with the wheel fits the view', async ({ page }) => {
  await rectangle(page);
  const picture = () => canvas(page).evaluate((c: HTMLCanvasElement) => c.toDataURL());
  await page.getByTestId('view-2d').press('Home');
  const home = await picture();
  await page.evaluate(() => (window as unknown as W).billdcam.fitView(0, 0, 900, 900));
  await expect.poll(picture).not.toBe(home);
  await page.mouse.dblclick(...(await at(page, 5, 5)), { button: 'middle' });
  await expect.poll(picture).toBe(home);
});

test('placing text leaves the keys in the text box', async ({ page }) => {
  await page.keyboard.press('t');
  const text = box(page, 'Text');
  await page.keyboard.type('SH');
  await click(page, 5, 5);
  await expect(text).toBeFocused();
  await page.keyboard.type('OP');
  await expect(text).toHaveValue('SHOP');
});

test('a coaster from blank canvas to toolpaths, sizes typed', async ({ page }) => {
  await page.keyboard.press('c');
  for (const d of ['4', '3.5']) {
    await click(page, 5, 5);
    await page.keyboard.type(d);
    await page.keyboard.press('Enter');
  }
  await page.keyboard.press('Escape');
  await openSetup(page);
  await setup(page).getByRole('button', { name: 'Shape', exact: true }).click();
  await click(page, 7, 5);
  await box(page, 'Thickness').fill('0.75');
  await box(page, 'Thickness').press('Enter');
  await page.getByRole('button', { name: 'OK', exact: true }).click();
  await click(page, 5, 5.5);
  await click(page, 5, 5.5, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Pocket toolpath' }).click();
  // The depth is all it still needs, so it can be typed straight away.
  await expect(box(page, 'Cut depth')).toBeFocused();
  await page.keyboard.type('0.25');
  await page.keyboard.press('Enter');
  const { toolpaths } = await getDoc(page);
  expect(toolpaths).toHaveLength(1);
  expect(toolpaths[0]!.cutDepth).toBeCloseTo(0.25 * 25.4);
  await expect(page.getByText('Enter the cut depth')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Simulate' })).toBeEnabled();
});

const way = (page: Page, name: string) => page.getByRole('group', { name: 'Draw from' }).getByRole('button', { name, exact: true }).click();

test('a rectangle from its center, and the choice stays for the next one', async ({ page }) => {
  await page.keyboard.press('r');
  await way(page, 'Center');
  await click(page, 5, 5);
  await click(page, 8, 7);
  const want = [[2, 3], [2, 7], [8, 3], [8, 7]];
  expect((await corners(page)).sort()).toEqual(want);
  await page.keyboard.press('c');
  await page.keyboard.press('r');
  await expect(page.getByRole('button', { name: 'Center', exact: true })).toHaveAttribute('aria-pressed', 'true');
  // Typed sizes are the whole width and height.
  await click(page, 10, 10);
  await page.keyboard.type('2');
  await page.keyboard.press('Tab');
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
  expect((await corners(page)).sort()).toEqual([...want, [11, 10.5], [11, 9.5], [9, 10.5], [9, 9.5]].sort());
});

test('a circle through three points, and an arc from its center typed size by size', async ({ page }) => {
  await page.keyboard.press('c');
  await way(page, '3 on edge');
  await click(page, 6, 3);
  await click(page, 3, 6);
  expect(await curves(page)).toBe(0);
  await click(page, 0, 3);
  const [c] = Object.values((await getDoc(page)).sketch.curves);
  expect(c!.kind).toBe('circle');
  expect(c!.r! / 25.4).toBeCloseTo(3, 3);

  await page.keyboard.press('a');
  await way(page, 'Center first');
  await click(page, 8, 8);
  await box(page, 'Radius').fill('2');
  await box(page, 'Radius').press('Enter');
  await box(page, 'Angle').fill('270');
  await box(page, 'Angle').press('Enter');
  await expect.poll(() => curves(page)).toBe(2);
  expect(Object.values((await getDoc(page)).sketch.curves).map((k) => k.kind)).toEqual(['circle', 'arc']);
});

test('the origin shows over a shape and points the way when it is out of view', async ({ page }) => {
  const color = async (x: number, y: number) => page.evaluate(([x, y]) => {
    const el = document.querySelector('[data-testid="view-2d"]') as HTMLCanvasElement;
    const k = el.width / el.clientWidth;
    return [...el.getContext('2d')!.getImageData(Math.round(x! * k), Math.round(y! * k), 1, 1).data.slice(0, 3)];
  }, [x, y]);
  const b = (await canvas(page).boundingBox())!;
  const [ox, oy] = await at(page, 0, 0);
  const red = await color(ox - b.x + 20, oy - b.y);
  expect(red[0]! - red[1]!).toBeGreaterThan(100);
  // Now up and to the right of it: the marker's outline sits at the bottom left corner.
  await page.evaluate(() => (window as unknown as W).billdcam.fitView(500, 500, 800, 800));
  await expect.poll(async () => {
    let dark = 0;
    for (let x = 4; x < 26; x++) for (let y = 4; y < 26; y += 3) if ((await color(x, b.height - y))[0]! < 90) dark++;
    return dark;
  }).toBeGreaterThan(3);
});

test('dragging one of two circles on a centre moves it alone, by its middle or another spot', async ({ page }) => {
  await page.keyboard.press('c');
  for (const r of [3, 2]) {
    await click(page, 5, 5);
    await click(page, 5 + r, 5);
  }
  await page.keyboard.press('Escape');
  expect(Object.keys((await getDoc(page)).sketch.points)).toHaveLength(1);
  const circles = async () => {
    const { points, curves } = (await getDoc(page)).sketch as unknown as { points: Record<string, { x: number; y: number }>; curves: Record<string, { center: string; r: number }> };
    return Object.values(curves).map((c) => [c.r, points[c.center]!.x, points[c.center]!.y].map((v) => Number((v / 25.4).toFixed(3))));
  };
  const drag = async (from: [number, number], to: [number, number]) => {
    await page.mouse.move(...(await at(page, ...from)));
    await page.mouse.down();
    await page.mouse.move(...(await at(page, ...to)), { steps: 5 });
    await page.mouse.up();
  };
  await click(page, 7, 5);
  await drag([5, 5], [8, 9]);
  expect(await circles()).toEqual([[3, 5, 5], [2, 8, 9]]);

  // By its bottom left corner: that is what lands on the origin.
  await page.getByRole('group', { name: 'Drag from' }).getByRole('button', { name: 'Front left' }).click();
  await drag([8, 9], [2.02, 2.03]);
  expect(await circles()).toEqual([[3, 5, 5], [2, 2, 2]]);
  await page.keyboard.press('Control+z');
  expect(await circles()).toEqual([[3, 5, 5], [2, 8, 9]]);
});
