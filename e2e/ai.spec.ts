import { expect, test, type Page } from '@playwright/test';

// AI control as the user sees it. In the real program calls arrive from the AI
// app (src-tauri/tests/ai.rs); here an event stands in for them.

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

interface Answer {
  content: { type: string; text?: string; data?: string }[];
  isError?: boolean;
}
type Doc = { sketch: { curves: Record<string, object> }; stock: object | null; texts: object[] };
const getDoc = (page: Page) => page.evaluate(() => (window as unknown as { billdcam: { getDocument(): Doc } }).billdcam.getDocument());
const curves = async (page: Page) => Object.keys((await getDoc(page)).sketch.curves).length;

/** The answer, or null when nobody is listening. */
const call = (page: Page, tool: string, args: object = {}) =>
  page.evaluate(
    ([tool, args]) =>
      new Promise<Answer | null>((reply) => {
        const timer = setTimeout(() => reply(null), 4000);
        const answered = (a: Answer) => {
          clearTimeout(timer);
          reply(a);
        };
        window.dispatchEvent(new CustomEvent('billdcam-ai-call', { detail: { tool, args, reply: answered } }));
      }),
    [tool, args] as const,
  );
const good = async (page: Page, tool: string, args: object = {}) => {
  const a = await call(page, tool, args);
  expect(a?.isError, JSON.stringify(a)).toBeFalsy();
  return a!.content[0]!;
};

const dialog = (page: Page) => page.getByRole('dialog', { name: 'AI control' });
const openDialog = async (page: Page) => {
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await page.getByRole('menuitem', { name: 'AI control…' }).click();
};
const turnOn = async (page: Page) => {
  await openDialog(page);
  await dialog(page).getByRole('button', { name: 'On', exact: true }).click();
  await expect(dialog(page)).toContainText('claude mcp add billdcam');
  await dialog(page).getByRole('button', { name: 'Close' }).click();
};
const circle = { shapes: [{ kind: 'circle', center: [0, 0], diameter: 4 }] };
const sign = (page: Page) => page.getByRole('button', { name: 'AI on' });

test('off until turned on, off again when turned off or started again', async ({ page }) => {
  await expect(sign(page)).toBeHidden();
  expect(await call(page, 'draw', circle)).toBeNull();
  await turnOn(page);
  await good(page, 'draw', circle);
  expect(await curves(page)).toBe(1);
  await sign(page).click();
  await expect(page.getByRole('list', { name: 'AI activity' })).toContainText(/Draw shapes: C\d+: closed, 4 x 4/);
  await dialog(page).getByRole('button', { name: 'Off', exact: true }).click();
  await expect(sign(page)).toBeHidden();
  expect(await call(page, 'draw', circle)).toBeNull();
  expect(await curves(page)).toBe(1);
  await dialog(page).getByRole('button', { name: 'On', exact: true }).click();
  await expect(sign(page)).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('view-2d')).toBeVisible();
  await expect(sign(page)).toBeHidden();
});

test('draws, writes and builds with no stock, and the user undoes it one step at a time', async ({ page }) => {
  await turnOn(page);
  await good(page, 'draw', { shapes: [{ kind: 'rectangle', center: [0, 0], width: 12, height: 5, corner_radius: 0.5 }] });
  await expect(page.getByText('AI: Draw')).toBeVisible();
  // In a browser the only fonts are the ones opened from files.
  expect((await call(page, 'write_text', { text: 'x' }))?.isError).toBe(true);
  await page.getByTestId('view-2d').hover();
  await page.keyboard.press('t');
  await page.getByTestId('font-file').setInputFiles('node_modules/@expo-google-fonts/roboto-slab/700Bold/RobotoSlab_700Bold.ttf');
  await expect(page.getByRole('button', { name: 'Font', exact: true })).toHaveText('Roboto Slab');
  await page.keyboard.press('Escape');
  const wrote = await good(page, 'write_text', { text: 'WORKSHOP', height: 1.25, at: [0, 0] });
  expect(wrote.text).toContain('in Roboto Slab Bold');
  await good(page, 'build', { action: 'extrude', inside: [[-5.5, 2]], distance: 0.75 });
  const doc = await getDoc(page);
  expect(doc.stock).toBeNull();
  expect(doc.texts).toHaveLength(1);
  for (const view of ['top', '3d']) {
    const p = await good(page, 'look', { view });
    expect(p.type).toBe('image');
    expect(p.data!.length).toBeGreaterThan(5000);
    expect(p.data!.startsWith('iVBOR')).toBe(true);
  }
  await page.getByTestId('view-2d').hover();
  for (let i = 0; i < 3; i++) await page.keyboard.press('Control+z');
  expect(await curves(page)).toBe(0);
});

test('waits for a drag to end, and for an open dialog to be closed', async ({ page }) => {
  await turnOn(page);
  const box = (await page.getByTestId('view-2d').boundingBox())!;
  await page.mouse.move(box.x + 300, box.y + 300);
  await page.mouse.down();
  await page.mouse.move(box.x + 400, box.y + 400);
  const asked = call(page, 'draw', circle);
  await page.waitForTimeout(300);
  expect(await curves(page)).toBe(0);
  await page.mouse.up();
  expect((await asked)?.isError).toBeFalsy();
  expect(await curves(page)).toBe(1);

  await page.getByRole('menuitem', { name: 'CAM', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Bit library…' }).click();
  const refused = await call(page, 'draw', circle);
  expect(refused?.isError).toBe(true);
  expect(refused!.content[0]!.text).toContain('dialog is open');
  expect(await curves(page)).toBe(1);
});

test('switching the section off ends it', async ({ page }) => {
  await turnOn(page);
  await page.getByRole('menuitem', { name: 'Developer' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'AI control', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(sign(page)).toBeHidden();
  expect(await call(page, 'draw', circle)).toBeNull();
  await page.getByRole('menuitem', { name: 'File', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Save as…' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'AI control…' })).toBeHidden();
});
