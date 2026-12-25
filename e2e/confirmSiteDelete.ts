import type { Page } from "@playwright/test";

/**
 * Finishes the "Delete site" dialog: types the site name it asks for (shown in
 * the field's label) and confirms. The dialog must already be open.
 */
export async function confirmSiteDelete(page: Page): Promise<void> {
  const name = await page.locator('label[for="delete-confirm-name"] code').innerText();
  await page.locator("#delete-confirm-name").fill(name);
  await page.getByRole("button", { name: /yes.*delete/i }).click();
}
