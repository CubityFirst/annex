import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Outlet, Route, Routes } from "react-router-dom";

// Every react-markdown render is one full parse of its content. The page has no
// AI summary in these tests, so the print copy is the only user of it.
const parse = vi.hoisted(() => vi.fn());
vi.mock("react-markdown", async importOriginal => {
  const actual = await importOriginal<typeof import("react-markdown")>();
  return {
    ...actual,
    default: (props: Parameters<typeof actual.default>[0]) => {
      parse(props.children);
      return <actual.default {...props} />;
    },
  };
});

vi.mock("@/components/wysiwyg/WysiwygEditor", () => ({
  WysiwygEditor: ({ value }: { value: string }) => <div data-testid="reading">{value}</div>,
}));

const apiFetch = vi.hoisted(() => vi.fn());
const apiFetchJson = vi.hoisted(() => vi.fn());
vi.mock("@/lib/apiFetch", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/apiFetch")>(), apiFetchJson, apiFetch }));

// jsdom can't lay diagrams out. Each drawing names the theme it was drawn in.
const mermaid = vi.hoisted(() => {
  let theme = "";
  return {
    initialize: (o: { theme: string }) => { theme = o.theme; },
    render: async (_id: string, code: string) => ({ svg: `<svg data-theme="${theme}"><text>${code}</text></svg>` }),
  };
});
vi.mock("mermaid", () => ({ default: mermaid }));

import { TestRouter } from "@/test/TestRouter";
import { DocPage } from "./DocPage";

const CONTENT = "# One\n\nSee [[Target]].\n\n![photo](/api/files/f1/content)";
const OLD_CONTENT = "Old text.";
const REVISION = { id: "r1", editor_id: "u1", editor_name: "Ann", created_at: "2026-01-01T00:00:00Z", changelog: null, contributors: null, title: "Page" };
const LAYOUT = {
  docs: [{ id: "d1", title: "Page", folder_id: null }, { id: "d2", title: "Target", folder_id: null }],
  folders: [],
  projectName: "Site",
  updateDocTitle: () => {},
  addDoc: () => {},
  setBreadcrumbs: () => {},
  headerActionSlot: null,
  projectPublishedAt: null,
  changelogMode: "off",
  aiEnabled: false,
  aiSummarizationType: "manual",
  projectFeatures: 0,
  currentUser: null,
};

const copy = () => document.querySelector("article .pdf-print-mirror");
let finishImage: (r: unknown) => void;

async function openDoc(content = CONTENT) {
  const responses: Record<string, unknown> = {
    "/api/docs/d1": { id: "d1", title: "Page", content, folder_id: null, updated_at: "2026-01-01T00:00:00Z", published_at: null, show_heading: 1, show_last_updated: 1, myRole: "editor" },
    "/api/docs/d1/revisions": [REVISION],
    "/api/docs/d1/revisions/r1": { ...REVISION, content: OLD_CONTENT },
  };
  apiFetchJson.mockImplementation(async (url: string) => ({ ok: true, data: responses[url.split("?")[0]] }));
  render(
    <TestRouter initialEntries={["/projects/p1/docs/d1"]}>
      <Routes>
        <Route element={<Outlet context={LAYOUT} />}>
          <Route path="/projects/:projectId/docs/:docId" element={<DocPage />} />
        </Route>
      </Routes>
    </TestRouter>,
    { container: document.body.appendChild(Object.assign(document.createElement("div"), { id: "app" })) },
  );
  await screen.findByTestId("reading");
}

async function openExport() {
  await userEvent.click(screen.getByRole("button", { name: /more/i }));
  await userEvent.click(await screen.findByRole("menuitem", { name: /pdf/i }));
}

describe("DocPage print copy", () => {
  beforeEach(() => {
    parse.mockClear();
    apiFetch.mockReset();
    apiFetch.mockImplementation(() => new Promise(resolve => { finishImage = resolve; }));
    window.print = vi.fn();
  });

  it("is not built, and loads no images, when a document opens", async () => {
    await openDoc();
    expect(copy()).toBeNull();
    expect(parse).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it("is built when the export dialog opens, and holds Export back until its images are in", async () => {
    await openDoc();
    await openExport();
    await waitFor(() => expect(copy()?.querySelector("h1#one")).toHaveTextContent("One"));
    expect(copy()!.querySelector("a")).toHaveAttribute("href", "/projects/p1/docs/d2");
    expect(parse.mock.calls).toEqual([[CONTENT]]);
    expect(screen.getByRole("button", { name: /Preparing/ })).toBeDisabled();

    await act(async () => finishImage({ ok: false }));
    await userEvent.click(await screen.findByRole("button", { name: "Export" }));
    await waitFor(() => expect(window.print).toHaveBeenCalledTimes(1));
    // Kept until the browser is done with it.
    expect(document.querySelector("#pdf-print-root h1#one")).not.toBeNull();
    expect(copy()).not.toBeNull();
    fireEvent(window, new Event("afterprint"));
    expect(copy()).toBeNull();
    expect(document.getElementById("pdf-print-root")).toBeNull();
    expect(parse).toHaveBeenCalledTimes(1);
  });

  it("gives diagrams and code blocks no second box, and draws diagrams for both themes", async () => {
    await openDoc("```mermaid\ngraph TD\n```\n\n```mermaid\npie\n```\n\n```\nplain text\n```\n\n```js\nlet a = 1;\n```\n\nSome `inline` code.");
    await openExport();
    await waitFor(() => expect(copy()?.querySelectorAll("svg[data-theme]")).toHaveLength(4));
    // An outer <pre> is the page's dark frame, and its font cuts labels off.
    expect(copy()!.querySelector("pre .cm-mermaid, pre pre, pre div")).toBeNull();
    const drawn = (theme: string) => [...copy()!.querySelectorAll(`svg[data-theme="${theme}"]`)];
    expect(drawn("neutral").map(d => d.textContent)).toEqual(["graph TD", "pie"]);
    expect(drawn("dark").map(d => d.textContent)).toEqual(["graph TD", "pie"]);
    for (const d of drawn("neutral")) expect(d.closest(".dark\\:hidden")).not.toBeNull();
    for (const d of drawn("dark")) expect(d.closest(".hidden.dark\\:block")).not.toBeNull();
    // Both fences are cards, with or without a language; inline code isn't.
    const text = (el: Element) => el.textContent!.trim();
    await waitFor(() => expect([...copy()!.querySelectorAll("pre")].map(text)).toEqual(["plain text", "let a = 1;"]));
    for (const pre of copy()!.querySelectorAll("pre")) expect(pre.closest(".not-prose")).not.toBeNull();
    expect(copy()!.querySelector("p code")).toHaveTextContent("inline");
  });

  it("prints from the start of the page, so arrowheads aren't looked up in the hidden original", async () => {
    await openDoc("Text.");
    await openExport();
    await userEvent.click(await screen.findByRole("button", { name: "Export" }));
    await waitFor(() => expect(window.print).toHaveBeenCalledTimes(1));
    expect(document.body.firstElementChild).toHaveAttribute("id", "pdf-print-root");
    fireEvent(window, new Event("afterprint"));
  });

  it("is dropped again on Cancel", async () => {
    await openDoc();
    await openExport();
    await waitFor(() => expect(copy()).not.toBeNull());
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(copy()).toBeNull();
    expect(window.print).not.toHaveBeenCalled();
  });

  it("holds the old version while one is being viewed", async () => {
    await openDoc();
    await userEvent.click(screen.getByTitle("View history"));
    await userEvent.click(await screen.findByRole("button", { name: /Ann/ }));
    await waitFor(() => expect(screen.getByTestId("reading")).toHaveTextContent(OLD_CONTENT));
    await userEvent.keyboard("{Escape}");
    await openExport();
    await waitFor(() => expect(copy()).toHaveTextContent(OLD_CONTENT));
    expect(parse.mock.calls).toEqual([[OLD_CONTENT]]);
  });
});
