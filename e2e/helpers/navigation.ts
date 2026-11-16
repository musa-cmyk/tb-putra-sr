import type { Page } from '@playwright/test';

// UI-SHELL-01: the primary navigation is a sidebar on wide screens and a menu drawer on narrow
// screens (language and theme switches live in it too).
const toggle = (page: Page) => page.locator('button[aria-controls="app-sidebar-panel"]');

/** Opens the drawer when it is collapsed; returns whether it had to be opened. */
export async function openPrimaryNav(page: Page): Promise<boolean> {
  const button = toggle(page);
  if (!(await button.isVisible())) return false;
  if ((await button.getAttribute('aria-expanded')) === 'true') return false;
  await button.click();
  return true;
}

/** Closes the drawer on narrow screens so it does not cover the page. */
export async function closePrimaryNav(page: Page): Promise<void> {
  const button = toggle(page);
  if ((await button.isVisible()) && (await button.getAttribute('aria-expanded')) === 'true')
    await button.click();
}

/** Follows a link in the primary navigation, opening the drawer first when needed. */
export async function openPrimaryLink(page: Page, name: string): Promise<void> {
  await openPrimaryNav(page);
  await page
    .getByRole('navigation', { name: 'Primary navigation' })
    .getByRole('link', { name, exact: true })
    .click();
}
