/**
 * E2E tests for the /demo sandbox (linked from the landing page's "See a
 * demo"). Demo mode patches window.fetch with an in-memory mock API
 * (frontend/src/lib/demoServer.ts), so these tests only need the frontend dev
 * server - no auth/API worker state is touched and nothing is left behind.
 *
 * Demo mode is flagged in sessionStorage, so every test gets a clean sandbox
 * simply by navigating to /demo in its own browser context.
 */

import { test, expect, type Page } from "@playwright/test";
import { scrollUntilVisible } from "../helpers";

const BANNER_TEXT = "You’re exploring a demo. Changes stay in this tab and are lost when you reload.";

async function enterDemo(page: Page) {
  await page.goto("/demo");
  await page.waitForURL("**/dashboard");
  await expect(page.getByText(BANNER_TEXT)).toBeVisible();
}

test.describe("demo sandbox", () => {
  test("landing page 'See a demo' links to /demo", async ({ page }) => {
    await page.goto("/");
    // The hero and the closing CTA band both link to the demo.
    const demoLink = page.locator('a:has-text("See a demo")').first();
    await expect(demoLink).toHaveAttribute("href", "/demo");
  });

  test("boots into the dashboard with the demo site; site creation is refused", async ({ page }) => {
    await enterDemo(page);
    await expect(page.getByRole("heading", { name: "Demo Site" })).toBeVisible();

    await page.click("text=New site");
    await page.fill("#site-name", "My Real Site");
    await page.click('button:has-text("Create site")');
    await expect(page.getByText("Site creation is disabled in the demo.")).toBeVisible();
  });

  test("file manager lists seeded content and search finds it", async ({ page }) => {
    await enterDemo(page);
    await page.click('div.cursor-pointer:has-text("Demo Site")');
    // The doc title appears in both the sidebar tree and the file-manager
    // list, so a bare getByText trips strict mode.
    await expect(page.getByText("Welcome to the Annex demo").first()).toBeVisible();
    await expect(page.getByText("demo-illustration.svg").first()).toBeVisible();
    await expect(page.getByText("kickoff-notes.txt").first()).toBeVisible();
    await expect(page.getByText("roadmap.excalidraw").first()).toBeVisible();
    await expect(page.getByText("Guides").first()).toBeVisible();

    await page.keyboard.press("Control+k");
    await page.fill("[cmdk-input]", "coffee");
    const palette = page.getByRole("dialog");
    await expect(palette.getByText("Coffee brewing guide", { exact: true })).toBeVisible();

    // Open the search hit - this doc has frontmatter tags, which DocPage
    // JSON.parses, so it guards the demo store's tags encoding too.
    await palette.getByText("Coffee brewing guide", { exact: true }).click();
    await expect(page.getByText("Weigh everything").first()).toBeVisible();
  });

  test("doc renders, edits save into the in-memory store, history grows", async ({ page }) => {
    await enterDemo(page);
    await page.click('div.cursor-pointer:has-text("Demo Site")');
    await page.click("text=Welcome to the Annex demo");
    await expect(page.getByText("Go ahead, break things").first()).toBeVisible();

    // Scroll until the image widget mounts, then require a visible img served
    // from the in-memory store: raster images resolve to blob: URLs; SVGs
    // (like the seeded demo illustration) resolve to non-navigable data: URLs
    // (AuthenticatedImage's stored-XSS defence).
    await scrollUntilVisible(page, page.locator('img[src^="blob:"]:visible, img[src^="data:image"]:visible').first());

    await page.click('button[title="Edit document"]');
    await page.click(".cm-content");
    await page.keyboard.press("Control+End");
    await page.keyboard.type("\n\nEdited locally in the demo e2e test.");
    await page.click('button:has-text("Save")');
    // Back in the reading view - scroll until the appended paragraph mounts.
    await expect(page.locator(".cm-content")).toBeVisible();
    await scrollUntilVisible(page, page.locator(".cm-content").getByText("Edited locally in the demo e2e test."));

    await page.click('button[title="View history"]');
    await expect(page.getByText("Current version")).toBeVisible();
    await expect(page.getByText("Added the feature checklist")).toBeVisible();
  });

  test("unsaved edits survive links and Back until the user agrees to lose them", async ({ page }) => {
    await enterDemo(page);
    await page.click('div.cursor-pointer:has-text("Demo Site")');
    await page.click("text=Welcome to the Annex demo");
    await page.click('button[title="Edit document"]');
    await page.click(".cm-content");
    await page.keyboard.press("Control+Home");
    await page.keyboard.type("Half a thought. ");
    const url = page.url();
    const question = page.getByRole("alertdialog", { name: "Leave without saving?" });

    for (const leave of [
      () => page.getByRole("link", { name: "Coffee brewing guide" }).first().click(),
      () => page.locator(".cm-content").getByRole("link", { name: "Editor tour" }).click(),
      () => page.evaluate(() => window.history.back()),
    ]) {
      await leave();
      await question.getByRole("button", { name: "Keep editing" }).click();
      await expect(question).toBeHidden();
      await expect(page).toHaveURL(url);
      await expect(page.locator(".cm-content").getByText("Half a thought.")).toBeVisible();
    }

    await page.evaluate(() => window.history.back());
    await question.getByRole("button", { name: "Leave without saving" }).click();
    await expect(page).not.toHaveURL(url);
    await expect(page.getByText("kickoff-notes.txt").first()).toBeVisible();
  });

  test("diagram labels fit their boxes in every reading font", async ({ page }) => {
    await enterDemo(page);
    await page.click('div.cursor-pointer:has-text("Demo Site")');
    await page.click("text=Coffee brewing guide");
    await page.click('button[title="Edit document"]');
    await page.click(".cm-content");
    await page.keyboard.press("Control+A");
    await page.keyboard.insertText("```mermaid\ngraph TD\n  A[Weigh the coffee beans] -->|then grind| B[Brew for four minutes]\n```\n\nDone.");
    await page.click('button:has-text("Save")');
    await expect(page.locator(".cm-mermaid svg").first()).toBeVisible({ timeout: 30000 });

    for (const font of ["DM Sans", "DM Mono", "OpenDyslexic"]) {
      const cutOff = await page.evaluate(async font => {
        await Promise.all([document.fonts.load(`16px "${font}"`), document.fonts.ready]);
        document.documentElement.style.setProperty("--reading-font", `"${font}"`);
        return [...document.querySelectorAll(".cm-mermaid foreignObject")].filter(box => {
          const text = document.createRange();
          text.selectNodeContents(box);
          return text.getBoundingClientRect().width > box.getBoundingClientRect().width + 1;
        }).map(box => box.textContent);
      }, font);
      expect(cutOff, font).toEqual([]);
    }
  });

  test("seeded drawing opens in the Excalidraw editor", async ({ page }) => {
    await enterDemo(page);
    await page.click('div.cursor-pointer:has-text("Demo Site")');
    await page.click("text=roadmap.excalidraw");
    // The @excalidraw/excalidraw bundle is lazy-loaded, allow it time in dev.
    await expect(page.locator(".excalidraw").first()).toBeVisible({ timeout: 30000 });
    await expect(page.getByText("Failed to load drawing")).not.toBeVisible();
  });

  test("public reading view is served from the in-memory store", async ({ page }) => {
    await enterDemo(page);
    // The demo site is seeded as published; the sessionStorage flag survives
    // the hard navigation, so /api/public/* for demo-site resolves in-memory.
    await page.goto("/s/demo-site/demo-doc-coffee");
    await expect(page.getByText("Weigh everything").first()).toBeVisible();
    // Site-published pages carry the sidebar nav built from the public listing.
    await expect(page.getByText("Editor tour").first()).toBeVisible();
  });

  test("site settings can unpublish and republish the demo site", async ({ page }) => {
    await enterDemo(page);
    await page.goto("/projects/demo-site/settings");
    await expect(page.getByText("Published", { exact: true })).toBeVisible();
    await page.click('button:has-text("Unpublish")');
    await expect(page.getByText("Site unpublished.")).toBeVisible();
    await expect(page.getByText("Private", { exact: true })).toBeVisible();
    await page.click('button:has-text("Publish site")');
    await expect(page.getByText("Site published.")).toBeVisible();
  });

  test("deleting a folder sends it to the recycle bin, and it can be restored", async ({ page }) => {
    await enterDemo(page);
    await page.goto("/projects/demo-site");
    const guidesRow = page.getByRole("row").filter({ has: page.getByLabel("Open folder Guides") });
    await expect(guidesRow).toBeVisible();

    await page.getByLabel("Actions for folder Guides").click();
    await page.getByRole("menuitem", { name: "Move to recycle bin" }).click();
    await expect(page.getByText(/will be moved to the recycle bin/)).toBeVisible();
    await page.getByRole("button", { name: "Move to recycle bin", exact: true }).click();
    await expect(page.getByText('Moved "Guides" to the recycle bin.')).toBeVisible();
    await expect(guidesRow).toHaveCount(0);

    // Client-side navigation only from here: a full reload reseeds the demo store.
    // The bin is a section of Site Settings.
    await page.getByTitle("Site settings").click();
    await expect(page.getByRole("heading", { name: "Recycle bin" })).toBeVisible();
    await expect(page.getByRole("main").getByText("Guides", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Restore Guides" }).click();
    await expect(page.getByText('Restored "Guides"')).toBeVisible();
    await expect(page.getByText("The recycle bin is empty")).toBeVisible();

    await page.getByRole("link", { name: "File manager" }).click();
    await expect(guidesRow).toBeVisible();
  });

  test("profile link: claim a username, open /@username, turn it off", async ({ page }) => {
    await enterDemo(page);
    await page.goto("/settings");
    const toggle = page.getByRole("switch", { name: "Profile link" });
    await expect(toggle).not.toBeChecked();
    await expect(page.locator("#profile-handle")).toHaveCount(0);

    await toggle.click();
    await page.fill("#profile-handle", "ad");
    await expect(page.getByText("Use 3–30 characters.")).toBeVisible();
    await page.fill("#profile-handle", "Demo-Person");
    await page.getByRole("button", { name: "Save username" }).click();
    await expect(page.getByText("Profile link turned on")).toBeVisible();

    // Client-side navigation only: a full reload reseeds the demo store.
    await page.getByRole("link", { name: /\/@demo-person$/ }).click();
    await page.waitForURL("**/@demo-person");
    await expect(page.getByRole("heading", { level: 1, name: "Demo User" })).toBeVisible();
    // Opened directly (no background page), the profile renders as a full page.
    await expect(page.getByText("@demo-person", { exact: true })).toBeVisible();

    await page.goBack();
    await page.getByRole("switch", { name: "Profile link" }).click();
    await expect(page.getByText("Turn off your profile link?")).toBeVisible();
    await page.getByRole("button", { name: "Turn off" }).click();
    await expect(page.getByText("Profile link turned off")).toBeVisible();
    await expect(page.locator("#profile-handle")).toHaveCount(0);
  });

  test("settings lists this browser as the only signed-in device", async ({ page }) => {
    await enterDemo(page);
    await page.goto("/settings");
    const security = page.locator("#security");
    await expect(security.getByRole("heading", { name: "Signed-in devices" })).toBeVisible();
    await expect(security.getByText("This browser (demo)")).toBeVisible();
    await expect(security.getByText("This device", { exact: true })).toBeVisible();
    // Nothing else is signed in, so there's nothing to sign out.
    await expect(security.getByRole("button", { name: /Sign out/ })).toHaveCount(0);
  });

  test("unknown /@username shows a 404; other unknown paths keep the plain 404", async ({ page }) => {
    await enterDemo(page);
    await page.goto("/@Nobody-Here");
    // Canonicalized to lowercase before resolving.
    await page.waitForURL("**/@nobody-here");
    await expect(page.getByText("Nobody is using")).toBeVisible();
    await expect(page.getByText(BANNER_TEXT)).toBeVisible(); // inside the app shell

    await page.goto("/not-a-real-page");
    await expect(page.getByText("The page you requested does not exist")).toBeVisible();
    await expect(page.getByText(BANNER_TEXT)).toHaveCount(0);
  });

  for (const theme of ["Light", "Dark"]) {
    test(`${theme} PDF export shows whole diagram labels`, async ({ page }) => {
      await page.addInitScript(() => { window.print = () => { document.title = "printed"; }; });
      await enterDemo(page);
      const id = await page.evaluate(async () => {
        const content = "```mermaid\ngraph TD\n  A[Start here] -->|order placed| B[Finish line]\n```\n\n```mermaid\nsequenceDiagram\n  A->>B: Hello\n```";
        const res = await fetch("/api/docs", { method: "POST", body: JSON.stringify({ title: "Diagrams", content, projectId: "demo-site" }) });
        return (await res.json()).data.id as string;
      });
      await page.evaluate((id) => {
        // Labels must fit in every reading font, not only the default one.
        document.documentElement.style.setProperty("--reading-font", "monospace");
        history.pushState({}, "", `/projects/demo-site/docs/${id}`);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }, id);
      await page.getByRole("button", { name: /more/i }).last().click();
      await page.getByRole("menuitem", { name: /pdf/i }).click();
      await page.locator("#pdf-theme").click();
      await page.getByRole("option", { name: theme }).click();
      await page.getByRole("button", { name: "Export", exact: true }).click();
      await expect(page).toHaveTitle("printed");
      await page.emulateMedia({ media: "print" });

      const print = page.locator("#pdf-print-root");
      await expect(print.locator("svg[aria-roledescription]:visible")).toHaveCount(2);
      const labels = await print.locator("foreignObject:visible").evaluateAll((boxes) => boxes.map((box) => {
        const text = document.createRange();
        text.selectNodeContents(box.firstElementChild!);
        return { label: box.textContent!.trim(), cut: text.getBoundingClientRect().width > box.getBoundingClientRect().width + 1 };
      }).filter((l) => l.label));
      expect(labels.map((l) => l.label).sort()).toEqual(["Finish line", "Start here", "order placed"]);
      expect(labels.filter((l) => l.cut)).toEqual([]);
    });
  }

  test("exit demo returns to the landing page", async ({ page }) => {
    await enterDemo(page);
    await page.click('button:has-text("Exit demo")');
    await page.waitForURL((url) => url.pathname === "/");
    await expect(page.getByText("See a demo").first()).toBeVisible();
  });
});
