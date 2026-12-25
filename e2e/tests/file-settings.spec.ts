/**
 * E2E test for per-document settings.
 *
 * Prerequisites - run from the monorepo root before starting tests:
 *   pnpm dev
 *
 * Covers:
 *   - Toggling "Show page heading" hides/restores the rendered <h1>
 *   - Toggling "Show last updated" hides/restores the "Last updated · X min read" line
 *   - Frontmatter `hide_title: true` overrides the show_heading setting
 *   - The document settings dialog opens via the gear button in the toolbar
 */

import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { createDoc, createSite, putDoc } from "../helpers";
import { devSignIn } from "../signIn";
import { confirmSiteDelete } from "../confirmSiteDelete";

const RUN_ID = Date.now();
const EMAIL = `e2e-docset-${RUN_ID}@example.com`;
const NAME = "E2E DocSettings User";
const PROJECT_NAME = `E2E Project DocSettings ${RUN_ID}`;
const FAKE_IP = `10.${Math.floor(RUN_ID / 1e10) % 256}.${Math.floor(RUN_ID / 1e7) % 256}.${(RUN_ID + 12) % 256}`;

let context: BrowserContext;
let page: Page;
let projectId = "";
let docId = "";
let projectSettingsUrl = "";

async function injectFakeIp(ctx: BrowserContext) {
  await ctx.route("**/api/**", async (route) => {
    await route.continue({ headers: { ...route.request().headers(), "CF-Connecting-IP": FAKE_IP } });
  });
}

async function openDocSettings(p: Page) {
  // Document settings lives in the doc toolbar's "More actions" menu.
  await p.getByRole("button", { name: "More actions" }).click();
  await p.getByRole("menuitem", { name: "Document settings" }).click();
  await expect(p.getByRole("dialog", { name: "Document settings" })).toBeVisible({ timeout: 5000 });
}

async function closeDocSettings(p: Page) {
  await p.keyboard.press("Escape");
  await expect(p.getByRole("dialog", { name: "Document settings" })).not.toBeVisible({ timeout: 5000 });
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  context = await browser.newContext();
  await injectFakeIp(context);
  page = await context.newPage();
});

test.afterAll(async () => {
  if (page && projectSettingsUrl) {
    try {
      await page.goto(projectSettingsUrl, { timeout: 10000 });
      const btn = page.getByRole("button", { name: /delete site/i });
      if (await btn.isVisible({ timeout: 3000 })) {
        await btn.click();
        await page.getByRole("alertdialog").waitFor({ timeout: 5000 });
        await confirmSiteDelete(page);
        await page.waitForURL(/\/(dashboard|projects(?!\/[a-z0-9]))/, { timeout: 15000 });
      }
    } catch { /* */ }
  }
  await context.close();
});

test("sets up a project + doc", async () => {
  await devSignIn(page, { email: EMAIL, name: NAME });

  projectId = await createSite(page, PROJECT_NAME);
  projectSettingsUrl = `/projects/${projectId}/settings`;

  docId = await createDoc(page, "Settings Doc");

  await putDoc(page, docId, "Settings Doc", "# Heading from body\n\nBody content here.");
  await page.goto(`/projects/${projectId}/docs/${docId}`);
  await expect(page.locator(".cm-content")).toBeVisible({ timeout: 10000 });
});

test("toggling 'Show page heading' off hides the rendered <h1>", async () => {
  await expect(page.locator("article").first().getByRole("heading", { name: "Settings Doc", level: 1 })).toBeVisible();

  await openDocSettings(page);
  await page.locator("#show-heading").click();
  // Wait for the toggle to settle (it dispatches a PATCH then re-renders).
  await expect(page.locator("#show-heading[data-state='unchecked']")).toBeVisible({ timeout: 5000 });
  await closeDocSettings(page);

  // The synthesised <h1 data-pdf-title> is what the toggle controls.
  await expect(page.locator("article [data-pdf-title]")).toHaveCount(0);

  // Re-open and toggle back on; the heading returns.
  await openDocSettings(page);
  await page.locator("#show-heading").click();
  await expect(page.locator("#show-heading[data-state='checked']")).toBeVisible({ timeout: 5000 });
  await closeDocSettings(page);
  await expect(page.locator("article [data-pdf-title]")).toBeVisible({ timeout: 5000 });
});

test("toggling 'Show last updated' off hides the metadata line", async () => {
  await expect(page.locator("article [data-pdf-last-updated]")).toBeVisible();

  await openDocSettings(page);
  await page.locator("#show-last-updated").click();
  await expect(page.locator("#show-last-updated[data-state='unchecked']")).toBeVisible({ timeout: 5000 });
  await closeDocSettings(page);

  await expect(page.locator("article [data-pdf-last-updated]")).toHaveCount(0);

  await openDocSettings(page);
  await page.locator("#show-last-updated").click();
  await expect(page.locator("#show-last-updated[data-state='checked']")).toBeVisible({ timeout: 5000 });
  await closeDocSettings(page);
  await expect(page.locator("article [data-pdf-last-updated]")).toBeVisible({ timeout: 5000 });
});

test("frontmatter hide_title: true overrides the show_heading setting", async () => {
  await putDoc(
    page,
    docId,
    "Settings Doc",
    "---\ntitle: From Frontmatter\nhide_title: true\n---\n\nBody only.",
  );
  await page.reload();
  await expect(page.locator(".cm-content")).toBeVisible({ timeout: 10000 });

  // hide_title: true wins over the show_heading switch.
  await expect(page.locator("article [data-pdf-title]")).toHaveCount(0);
});
