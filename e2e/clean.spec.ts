import { existsSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// Clean up a picture before tracing: upscale it, take the background out, and touch that up.

/** The downloaded background remover. CI fetches it; without it that test is skipped. */
const MODEL = process.env.BILLDCAM_CUTOUT_MODEL ?? '';

let errors: string[] = [];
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

const panel = (page: Page) => page.getByRole('complementary', { name: 'Trace picture' });
const count = (page: Page) => page.getByTestId('trace-count');
const pixels = (page: Page) => page.getByTestId('trace-pixels');
const button = (page: Page, name: string) => panel(page).getByRole('button', { name, exact: true });

/** Draw a picture with some canvas code and open it as a file. */
async function open(page: Page, width: number, height: number, draw: string) {
  const url = await page.evaluate(
    ([w, h, draw]) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      new Function('g', draw)(c.getContext('2d')!);
      return c.toDataURL('image/png');
    },
    [width, height, draw] as const,
  );
  await page.getByTestId('picture-file').setInputFiles({ name: 'art.png', mimeType: 'image/png', buffer: Buffer.from(url.split(',')[1]!, 'base64') });
  await expect(count(page)).toContainText('shape');
}
const DISC = "g.fillStyle='#fff';g.fillRect(0,0,150,100);g.fillStyle='#000';g.beginPath();g.arc(75,50,30,0,7);g.fill()";

test('upscales a small picture without moving or resizing the art', async ({ page }) => {
  await open(page, 150, 100, DISC);
  await expect(pixels(page)).toHaveText('150 × 100 px');
  await button(page, 'Upscale').click();
  await expect(button(page, 'Undo upscale')).toBeVisible({ timeout: 30_000 });
  await expect(pixels(page)).toHaveText('600 × 400 px');
  await expect(panel(page).getByLabel('Width')).toHaveValue('6.000');
  await expect(count(page)).toHaveText('1 shape, 1 node');
  await button(page, 'Trace').click();
  const circle = await page.evaluate(() => {
    const { points, curves } = (window as any).billdcam.getDocument().sketch;
    const [c] = Object.values(curves) as any[];
    return { r: c.r / 25.4, at: [points[c.center].x / 25.4, points[c.center].y / 25.4] };
  });
  // 150 pixels are 6", so the disc is 1.2" in radius at 3, 2.
  expect(circle.r).toBeCloseTo(1.2, 1);
  expect(circle.at[0]).toBeCloseTo(3, 1);
  expect(circle.at[1]).toBeCloseTo(2, 1);
});

test('goes back to the picture as it was, and offers no upscale for a large one', async ({ page }) => {
  await open(page, 150, 100, DISC);
  await button(page, 'Upscale').click();
  await button(page, 'Undo upscale').click({ timeout: 30_000 });
  await expect(pixels(page)).toHaveText('150 × 100 px');
  await open(page, 2000, 1500, "g.fillRect(500,500,900,500)");
  await expect(button(page, 'Upscale')).toBeDisabled();
});

test('asks before getting the background remover, and turns down a wrong file', async ({ page }) => {
  await open(page, 150, 100, DISC);
  await button(page, 'Remove').click();
  const ask = page.getByRole('dialog', { name: 'Get the background remover' });
  await expect(ask).toContainText('224 MB');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toHaveCount(0);
  await expect(button(page, 'Remove')).toBeEnabled();

  await button(page, 'Remove').click();
  const chooser = page.waitForEvent('filechooser');
  await ask.getByRole('button', { name: 'Choose file…' }).click();
  await (await chooser).setFiles({ name: 'other.onnx', mimeType: 'application/octet-stream', buffer: Buffer.from('no') });
  await expect(page.getByText('That isn’t the right file')).toBeVisible();
  await expect(button(page, 'Remove')).toBeEnabled();
});

test('a picture saved without a background has a silhouette', async ({ page }) => {
  // White and red art on nothing: the white is art, not paper.
  await open(page, 300, 200, "g.fillStyle='#fff';g.fillRect(50,50,100,100);g.fillStyle='#c02020';g.fillRect(150,50,100,100)");
  await button(page, 'Silhouette').click();
  await expect(count(page)).toHaveText('1 shape, 4 nodes');
  await button(page, 'Colours').click();
  await expect(count(page)).toHaveText('2 shapes, 8 nodes');
  await expect(button(page, 'Clear part')).toHaveAttribute('aria-pressed', 'false');
});

test('removes the background, and the brush changes what stays', async ({ page }) => {
  test.skip(!existsSync(MODEL), 'needs the downloaded model: set BILLDCAM_CUTOUT_MODEL');
  test.setTimeout(240_000);
  // A mug in front of a wall and a table.
  await open(
    page,
    480,
    360,
    `const w=g.createLinearGradient(0,0,480,360);w.addColorStop(0,'#8fa7b5');w.addColorStop(1,'#5d7482');g.fillStyle=w;g.fillRect(0,0,480,360);
     g.fillStyle='#8a5a34';g.fillRect(0,250,480,110);
     g.strokeStyle='#d8432e';g.lineWidth=16;g.beginPath();g.arc(300,190,36,-1.5,1.5);g.stroke();
     const m=g.createLinearGradient(170,0,300,0);m.addColorStop(0,'#f0604a');m.addColorStop(1,'#b83020');g.fillStyle=m;g.fillRect(170,120,130,160);
     g.fillStyle='#fbeee8';g.beginPath();g.ellipse(235,120,65,16,0,0,7);g.fill()`,
  );
  await button(page, 'Remove').click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Choose file…' }).click();
  await (await chooser).setFiles(MODEL);
  await expect(button(page, 'Put back')).toBeVisible({ timeout: 180_000 });
  await button(page, 'Silhouette').click();
  // The mug, and its handle, which was drawn just short of touching it.
  await expect(count(page)).toHaveText(/^2 shapes/);

  const box = (await page.getByTestId('view-2d').boundingBox())!;
  const k = Math.min((box.width - 80) / 480, (box.height - 80) / 360);
  const at = (x: number, y: number) => [box.x + box.width / 2 + (x - 240) * k, box.y + box.height / 2 + (y - 180) * k] as const;
  // Keep a spot of the wall.
  await button(page, 'Keep').click();
  await page.mouse.click(...at(70, 80));
  await expect(count(page)).toHaveText(/^3 shapes/);
  await button(page, 'Undo').click();
  await expect(count(page)).toHaveText(/^2 shapes/);
  // Cut both in two.
  await button(page, 'Erase').click();
  await page.mouse.move(...at(140, 200));
  await page.mouse.down();
  await page.mouse.move(...at(250, 200), { steps: 5 });
  await page.mouse.move(...at(380, 200), { steps: 5 });
  await page.mouse.up();
  await expect(button(page, 'Undo')).toBeEnabled();
  await expect(count(page)).toHaveText(/^4 shapes/);
  await page.keyboard.press('Escape');
  await expect(button(page, 'Erase')).toHaveAttribute('aria-pressed', 'false');
  await button(page, 'Put back').click();
  await expect(button(page, 'Silhouette')).toHaveCount(0);
});
