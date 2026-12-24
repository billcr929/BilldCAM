import { expect, type Locator, type Page } from '@playwright/test';

// Steps that many of the tests share.

/** Which drop-down of the toolbar has a tool that isn't on the bar itself. */
const IN_MENU: Record<string, string> = { Curve: 'Draw', Text: 'Draw', Pattern: 'Edit', 'Close shapes': 'Edit', Parameters: 'Size', Nest: 'Toolpath' };

/** Pick a tool from the toolbar, by the way there is to it. */
export async function pickTool(page: Page, name: string) {
  const bar = page.getByRole('toolbar', { name: 'Tools' });
  const group = IN_MENU[name];
  if (!group) return bar.getByRole('button', { name, exact: true }).click();
  await bar.getByRole('button', { name: `${group} tools` }).click();
  await bar.getByRole('menuitem', { name }).click();
}

/** The stock setup screen's panel. */
export const setup = (page: Page) => page.getByRole('group', { name: 'Stock setup' });

/** The panel on the right: CAM, or stock setup while that is open. */
export const rightPanel = (page: Page) => page.locator('.panel-right');

/** Open stock setup from the CAM panel, in a job with no stock yet. */
export const openSetup = (page: Page) => page.getByRole('complementary', { name: 'CAM panel' }).getByRole('button', { name: 'Set up' }).click();

/** The Settings window. */
export const settings = (page: Page) => page.getByRole('dialog', { name: 'Settings' });
export const openSettings = (page: Page) => page.getByRole('menuitem', { name: 'Settings' }).click();
export const closeSettings = (page: Page) => settings(page).getByRole('button', { name: 'Close', exact: true }).click();
/** A part's switch in the phase checklist. */
const partSwitch = (page: Page, name: string) => settings(page).getByRole('group', { name, exact: true });
/** In the open Settings window: turn a part's switch over. */
export const flip = (page: Page, name: string) => partSwitch(page, name).locator('button[aria-pressed="false"]').click();

/** Press Simulate and wait until the simulator shows something. */
export async function simulate(page: Page) {
  await page.getByRole('complementary', { name: 'CAM panel' }).getByRole('button', { name: 'Simulate' }).click();
  const screen = page.getByRole('region', { name: 'Simulator' });
  await screen.getByTestId('sim-view').waitFor();
  await screen.getByText('Working…').waitFor({ state: 'detached', timeout: 60_000 });
  return screen;
}

/** Nothing it can't follow, no shank or nut in the wood, no rapid through it. */
export async function noProblems(screen: Locator) {
  await expect(screen.getByRole('alert')).toHaveCount(0);
  await expect(screen.getByRole('list', { name: 'Problems' })).toHaveCount(0);
  await expect(screen.locator('.form-error')).toHaveCount(0);
}

export const closeSim = (page: Page) => page.getByRole('region', { name: 'Simulator' }).getByRole('button', { name: 'Close' }).click();
