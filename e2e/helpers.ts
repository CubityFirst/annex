import { expect, type Locator, type Page } from "@playwright/test";

/** Submits the open "New site" dialog and returns the new site's id. */
export async function submitNewSite(page: Page): Promise<string> {
  // Retry: the local wrangler chain can drop the create-site POST under
  // full-suite load; the dialog stays open on failure, so re-clicking is safe.
  await expect(async () => {
    await page.getByRole("button", { name: "Create site" }).click();
    await expect(page).toHaveURL(/\/projects\/[a-z0-9-]+/, { timeout: 8000 });
  }).toPass({ timeout: 30000 });
  return page.url().match(/\/projects\/([a-z0-9-]+)/)![1];
}

/** Creates a site from the dashboard and returns its id. */
export async function createSite(page: Page, name: string): Promise<string> {
  await page.goto("/dashboard");
  await page.getByText("New site").click();
  await page.getByLabel("Name").fill(name);
  return submitNewSite(page);
}

/**
 * Creates an empty doc in the site or folder the page is showing and returns
 * its id. Docs are only created on first save, so this saves the empty draft.
 */
export async function createDoc(page: Page, title: string): Promise<string> {
  await page.getByRole("button", { name: "New document" }).click();
  await expect(page).toHaveURL(/\/docs\/new$/, { timeout: 10000 });
  // Save stays disabled on an empty, untitled draft - give it a title.
  await page.getByPlaceholder("Document title").fill(title);
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/docs\/(?!new$)[a-z0-9-]+$/, { timeout: 10000 });
  return page.url().match(/\/docs\/([a-z0-9-]+)/)![1];
}

export async function putDoc(page: Page, id: string, title: string, content: string) {
  // Retry once on 5xx - local wrangler dev intermittently drops requests
  // through the browser → vite → worker chain.
  const result = await page.evaluate(async ({ id, title, content }) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = localStorage.getItem("token");
      const res = await fetch(`/api/docs/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ title, content }),
      });
      if (res.status === 200) return { status: 200, body: "" };
      const body = await res.text();
      if (attempt === 0 && res.status >= 500) {
        await new Promise(r => setTimeout(r, 300));
        continue;
      }
      return { status: res.status, body };
    }
    return { status: 0, body: "" };
  }, { id, title, content });
  if (result.status !== 200) throw new Error(`PUT /docs/${id} failed (${result.status}): ${result.body}`);
}

// Reads the editor's plain text from a page. Uses CodeMirror's `.cm-content`
// DOM, which is what real users see; bypassing it would test the in-memory
// Y.Doc rather than that the editor actually rendered the synced update.
export async function readEditorText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const lines = Array.from(document.querySelectorAll(".cm-content .cm-line"));
    return lines.map(l => l.textContent ?? "").join("\n");
  });
}

// The reading view is CodeMirror-virtualized, and its scrollHeight grows as
// content mounts - a single scroll-to-bottom can land short. Keep scrolling
// until the target locator actually renders.
export async function scrollUntilVisible(page: Page, locator: Locator) {
  await expect(async () => {
    await page.evaluate(() => {
      const scroller = document.querySelector("main .overflow-y-auto");
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
    });
    await expect(locator).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 10000 });
}

/** Opens the pending-invites page and waits for the invite to `name` to show. */
export async function openPendingInvite(page: Page, name: string): Promise<void> {
  await page.goto("/invites/pending");
  await expect(page.getByRole("heading", { name: "Invites", exact: true })).toBeVisible({ timeout: 5000 });
  // The pending-invites fetch can get dropped by the local wrangler chain
  // under full-suite load - reload until the invite shows.
  await expect(async () => {
    if (!(await page.getByText(name).isVisible().catch(() => false))) {
      await page.reload();
    }
    await expect(page.getByText(name)).toBeVisible({ timeout: 5000 });
  }).toPass({ timeout: 30000 });
}

/** Accepts the invite shown by openPendingInvite and waits to land on `url`. */
export async function acceptInvite(page: Page, url: RegExp): Promise<void> {
  // The accept POST can get dropped by the local wrangler chain under
  // full-suite load; the page keeps the button enabled on failure, so re-click
  // until it navigates.
  await expect(async () => {
    await page.getByRole("button", { name: "Accept" }).click({ timeout: 3000 });
    await expect(page).toHaveURL(url, { timeout: 8000 });
  }).toPass({ timeout: 25000 });
}
