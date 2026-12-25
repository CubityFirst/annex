import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { Outlet, Route, Routes, useNavigate, type NavigateFunction } from "react-router-dom";

// The editor needs real layout; a marker with the text is enough here.
vi.mock("@/components/wysiwyg/WysiwygEditor", () => ({
  WysiwygEditor: ({ value }: { value: string }) => <div data-testid="doc">{value}</div>,
}));

import { TestRouter } from "@/test/TestRouter";
import { DocPage } from "./DocPage";

type Reply = { status: number; body: unknown };
let pending: Record<string, (r: Reply) => void>;
let navigate: NavigateFunction;

const doc = (id: string, content: string): Reply => ({
  status: 200,
  body: { ok: true, data: { id, title: `Title ${id}`, content, folder_id: null, updated_at: "2026-01-01", published_at: null, show_heading: 1, show_last_updated: 1, myRole: "editor" } },
});
const failed: Reply = { status: 500, body: { ok: false, error: "x", status: 500 } };
const answer = (id: string, r: Reply) => act(async () => { pending[`/api/docs/${id}`](r); });
const go = (id: string) => act(async () => { navigate(`/projects/p1/docs/${id}`); });

function Layout() {
  navigate = useNavigate();
  return <Outlet context={{
    updateDocTitle: vi.fn(), addDoc: vi.fn(), setBreadcrumbs: vi.fn(), headerActionSlot: null, projectName: "P",
    projectPublishedAt: null, changelogMode: "off", docs: [], folders: [], docsLoaded: true, foldersLoaded: true,
    aiEnabled: false, aiSummarizationType: "manual", projectFeatures: 0, currentUser: null,
  }} />;
}

beforeEach(async () => {
  pending = {};
  vi.stubGlobal("fetch", vi.fn((url: string) => new Promise<Response>(resolve => {
    pending[String(url)] = r => resolve(Response.json(r.body, { status: r.status }));
  })));
  render(
    <TestRouter initialEntries={["/projects/p1/docs/a"]}>
      <Routes><Route element={<Layout />}><Route path="/projects/:projectId/docs/:docId" element={<DocPage />} /></Route></Routes>
    </TestRouter>,
  );
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("moving from one document to another", () => {
  it("never leaves the first one on screen when the second fails to load", async () => {
    await answer("a", doc("a", "text of A"));
    expect(screen.getByTestId("doc").textContent).toBe("text of A");
    await go("b");
    await answer("b", failed);
    expect(screen.queryByText("text of A")).toBeNull();
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  it("ignores a late answer for the first one", async () => {
    await go("b");
    await answer("b", doc("b", "text of B"));
    await answer("a", doc("a", "text of A"));
    expect(screen.getByTestId("doc").textContent).toBe("text of B");
  });
});

it("opens a document with a stray % in a link", async () => {
  await answer("a", doc("a", "[Growth](100%-growth.md) and [x](doc://50%zz)"));
  expect(screen.getByTestId("doc").textContent).toContain("100%-growth.md");
});
