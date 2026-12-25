import { it, expect, beforeAll } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";
import { enterDemoMode } from "@/lib/demo";
import { installDemoServer } from "@/lib/demoServer";
import { DocPage } from "@/pages/DocPage";
import { TestRouter } from "@/test/TestRouter";
import { DocsLayout } from "./DocsLayout";

beforeAll(() => {
  enterDemoMode();
  installDemoServer();
});

it("resolves the demo site's wikilinks, on screen and in the print copy", async () => {
  // A small page of its own: the seeded ones hold images jsdom can't load.
  const created = await window.fetch("/api/docs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Links", content: "See [[Guides/Editor tour]] and [[Gone]]." }),
  });
  const { data: doc } = await created.json() as { data: { id: string } };
  const listing = await (await window.fetch("/api/docs?projectId=demo-site")).json() as { data: { id: string; title: string }[] };
  const tour = listing.data.find(d => d.title === "Editor tour")!.id;
  render(
    <TestRouter initialEntries={[`/projects/demo-site/docs/${doc.id}`]}>
      <Routes>
        <Route element={<DocsLayout />}>
          <Route path="/projects/:projectId/docs/:docId" element={<DocPage />} />
        </Route>
      </Routes>
    </TestRouter>,
  );
  // The print copy is only built while Export PDF is open.
  await userEvent.click(await screen.findByRole("button", { name: /more/i }));
  await userEvent.click(await screen.findByRole("menuitem", { name: /pdf/i }));
  await waitFor(() => {
    for (const root of [".cm-content", ".pdf-print-mirror"]) {
      expect(document.querySelector(`${root} a[href="/projects/demo-site/docs/${tour}"]`)).not.toBeNull();
      expect(document.querySelector(`${root} [title='Document not found: "Gone"']`)).not.toBeNull();
    }
  });
});
