import type { Page } from '@playwright/test';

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
