import { expect, test, type Page } from '@playwright/test';

// Trace a picture: open it, see the preview, change settings, crop, and add the shapes.

let errors: string[] = [];
type App = { billdcam: { getDocument(): Doc } };
interface Doc {
  layers: { name: string }[];
  sketch: { points: Record<string, { x: number; y: number }>; curves: Record<string, { kind: string; r?: number; layerId: string }> };
}

test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  await expect(page.getByTestId('view-2d')).toBeVisible();
});
test.afterEach(() => {
  expect(errors, 'errors in the page').toEqual([]);
});

const getDoc = (page: Page) => page.evaluate(() => (window as unknown as App).billdcam.getDocument());
const panel = (page: Page) => page.getByRole('complementary', { name: 'Trace picture' });
const count = (page: Page) => page.getByTestId('trace-count');

/** Draw a picture in the page and open it as a file. */
async function open(page: Page, draw: string, width = 600, height = 400) {
  const url = await page.evaluate(
    ([draw, w, h]) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d')!;
      g.fillStyle = '#fff';
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#000';
      for (const [kind, color, ...n] of JSON.parse(draw) as [string, string, ...number[]][]) {
        g.fillStyle = color;
        g.beginPath();
        if (kind === 'disc') g.arc(n[0]!, n[1]!, n[2]!, 0, 7);
        else g.rect(n[0]!, n[1]!, n[2]!, n[3]!);
        g.fill();
      }
      return c.toDataURL('image/png');
    },
    [draw, width, height] as const,
  );
  await page.getByTestId('picture-file').setInputFiles({ name: 'sign.png', mimeType: 'image/png', buffer: Buffer.from(url.split(',')[1]!, 'base64') });
}
const PLATE = JSON.stringify([['rect', '#000', 100, 100, 400, 200], ['disc', '#fff', 200, 200, 50]]);

test('traces a picture to true shapes at the size asked for', async ({ page }) => {
  await open(page, PLATE);
  await expect(count(page)).toHaveText('2 shapes, 5 nodes');
  await panel(page).getByLabel('Width').fill('12');
  await panel(page).getByLabel('Width').press('Enter');
  await expect(panel(page).getByLabel('Height')).toHaveValue('8.000');
  await panel(page).getByRole('button', { name: 'Trace', exact: true }).click();

  const doc = await getDoc(page);
  expect(doc.layers[0]!.name).toBe('sign');
  const curves = Object.values(doc.sketch.curves);
  expect(curves.map((c) => c.kind).sort()).toEqual(['circle', 'line', 'line', 'line', 'line']);
  // 600 pixels are 12", so the 50 pixel radius is 1".
  expect(curves.find((c) => c.kind === 'circle')!.r! / 25.4).toBeCloseTo(1, 2);
  // Picked and ready to size, with the CAM panel back.
  await expect(page.getByRole('group', { name: 'Selection', exact: true })).toContainText('5 selected');
  await expect(page.getByRole('complementary', { name: 'CAM panel' })).toBeVisible();
  // One step to undo.
  await page.keyboard.press('Control+z');
  expect(Object.keys((await getDoc(page)).sketch.curves)).toHaveLength(0);
});

test('the preview follows the settings, and Cancel adds nothing', async ({ page }) => {
  await open(page, JSON.stringify([['rect', '#000', 100, 100, 400, 200], ['rect', '#000', 20, 20, 10, 10]]));
  await expect(count(page)).toHaveText('2 shapes, 8 nodes');
  await panel(page).getByRole('slider', { name: 'Specks' }).fill('20');
  await expect(count(page)).toHaveText('1 shape, 4 nodes');
  await panel(page).getByLabel('Invert').check();
  await expect(count(page)).not.toHaveText('1 shape, 4 nodes');
  await panel(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(panel(page)).toHaveCount(0);
  expect(Object.keys((await getDoc(page)).sketch.curves)).toHaveLength(0);
});

test('merges what is closer than the distance typed, at the size of the picture', async ({ page }) => {
  // 600 pixels are 6", so the small square is 0.1".
  await open(page, JSON.stringify([['rect', '#000', 100, 100, 400, 200], ['rect', '#000', 20, 20, 10, 10]]));
  await expect(count(page)).toHaveText('2 shapes, 8 nodes');
  const merge = panel(page).getByLabel('Merge closer than');
  await merge.fill('0.05');
  await merge.press('Enter');
  await expect(count(page)).toHaveText('2 shapes, 8 nodes');
  await merge.fill('0.15');
  await merge.press('Enter');
  await expect(count(page)).toHaveText('1 shape, 4 nodes');
  await panel(page).getByLabel('Width').fill('12');
  await panel(page).getByLabel('Width').press('Enter');
  await expect(merge).toHaveValue('0.300');
});

test('colours come in on their own layers, and can be left out', async ({ page }) => {
  await open(page, JSON.stringify([['disc', '#c02020', 150, 200, 80], ['disc', '#2040a0', 420, 200, 80]]));
  await expect(panel(page).getByRole('group', { name: 'Colours to trace' }).getByRole('button')).toHaveCount(3);
  // The paper starts off left out.
  await expect(count(page)).toHaveText('2 shapes, 2 nodes');
  await expect(panel(page).getByRole('button', { name: 'Colour 1' })).toHaveAttribute('aria-pressed', 'false');
  await panel(page).getByRole('button', { name: 'Colour 3' }).click();
  await expect(count(page)).toHaveText('1 shape, 1 node');
  await panel(page).getByRole('button', { name: 'Colour 3' }).click();
  await expect(count(page)).toHaveText('2 shapes, 2 nodes');
  await panel(page).getByRole('button', { name: 'Trace', exact: true }).click();
  const doc = await getDoc(page);
  expect(doc.layers.map((l) => l.name)).toEqual(['sign 1', 'sign 2', 'Layer 1']);
  expect(Object.values(doc.sketch.curves).map((c) => c.kind)).toEqual(['circle', 'circle']);
});

test('crops to a box dragged on the canvas', async ({ page }) => {
  await open(page, PLATE);
  await expect(count(page)).toHaveText('2 shapes, 5 nodes');
  await page.waitForTimeout(100); // the view fits the picture just after it opens
  await panel(page).getByRole('button', { name: 'Crop' }).click();
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const k = Math.min((box.width - 80) / 600, (box.height - 80) / 400);
  const at = (x: number, y: number) => [box.x + box.width / 2 + (x - 300) * k, box.y + box.height / 2 + (y - 200) * k] as const;
  await page.mouse.move(...at(130, 130));
  await page.mouse.down();
  await page.mouse.move(...at(270, 270), { steps: 6 });
  await page.mouse.up();
  // Only the hole is left, inside a piece of the plate.
  await expect(panel(page).getByRole('button', { name: 'Whole picture' })).toBeVisible();
  await expect(count(page)).not.toHaveText('Tracing…');
  await panel(page).getByRole('button', { name: 'Trace', exact: true }).click();
  expect(Object.values((await getDoc(page)).sketch.curves).filter((c) => c.kind === 'circle')).toHaveLength(1);
});

test('says so when the file is not a picture', async ({ page }) => {
  await page.getByTestId('picture-file').setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('nope') });
  await expect(page.getByRole('status')).toContainText('Could not read broken.png');
  await expect(panel(page)).toHaveCount(0);
});
