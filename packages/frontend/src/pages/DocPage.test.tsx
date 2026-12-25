import { useState } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";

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

// jsdom has no layout, so the scroll-driven heading is set by hand.
let setActiveHeading: (id: string | null) => void;
vi.mock("@/hooks/useActiveHeading", () => ({
  useActiveHeading: () => {
    const [active, setActive] = useState<string | null>(null);
    setActiveHeading = setActive;
    return active;
  },
}));

vi.mock("@/components/wysiwyg/WysiwygEditor", () => ({ WysiwygEditor: () => null }));

const apiFetchJson = vi.hoisted(() => vi.fn());
vi.mock("@/lib/apiFetch", () => ({ apiFetchJson, apiFetch: vi.fn() }));

import { DocPage } from "./DocPage";

const CONTENT = "# One\n\nSee [[Target]].\n\n## Two\n\nMore text.";
const DOCS = [
  { id: "d1", title: "Page", folder_id: null },
  { id: "d2", title: "Target", folder_id: null },
];
const FOLDERS: never[] = [];

type Layout = { docs: typeof DOCS; folders: never[]; projectName: string };
let setLayout: (patch: Partial<Layout>) => void;

const noop = () => {};
// Stands in for DocsLayout: like the real one it builds a new context object on
// every render, while `docs` and `folders` keep their identity.
function FakeLayout() {
  const [layout, set] = useState<Layout>({ docs: DOCS, folders: FOLDERS, projectName: "Site" });
  setLayout = patch => set(prev => ({ ...prev, ...patch }));
  return (
    <Outlet
      context={{
        ...layout,
        updateDocTitle: () => {},
        addDoc: () => {},
        setBreadcrumbs: noop,
        headerActionSlot: null,
        projectPublishedAt: null,
        changelogMode: "off",
        aiEnabled: false,
        aiSummarizationType: "manual",
        projectFeatures: 0,
        currentUser: null,
      }}
    />
  );
}

function mirror() {
  return document.querySelector(".pdf-print-mirror")!;
}

const REVISION = { id: "r1", editor_id: "u1", editor_name: "Ann", created_at: "2026-01-01T00:00:00Z", changelog: null, contributors: null, title: "Page" };
const OLD_CONTENT = "Old text.";

async function openDoc() {
  const responses: Record<string, unknown> = {
    "/api/docs/d1": { id: "d1", title: "Page", content: CONTENT, folder_id: null, updated_at: "2026-01-01T00:00:00Z", published_at: null, show_heading: 1, show_last_updated: 1, myRole: "editor" },
    "/api/docs/d1/revisions": [REVISION],
    "/api/docs/d1/revisions/r1": { ...REVISION, content: OLD_CONTENT },
  };
  apiFetchJson.mockImplementation(async (url: string) => ({ ok: true, data: responses[url.split("?")[0]] }));
  render(
    <MemoryRouter initialEntries={["/projects/p1/docs/d1"]}>
      <Routes>
        <Route element={<FakeLayout />}>
          <Route path="/projects/:projectId/docs/:docId" element={<DocPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByText("More text.");
}

describe("DocPage print copy", () => {
  beforeEach(() => {
    parse.mockClear();
  });

  it("is parsed once when the document opens", async () => {
    await openDoc();
    expect(parse.mock.calls).toEqual([[CONTENT]]);
    expect(mirror().querySelector("h2#two")).toHaveTextContent("Two");
    expect(mirror().querySelector("a")).toHaveAttribute("href", "/projects/p1/docs/d2");
  });

  it("is not parsed again when the reader scrolls into another section", async () => {
    await openDoc();
    const before = mirror().innerHTML;
    parse.mockClear();
    act(() => setActiveHeading("one"));
    act(() => setActiveHeading("two"));
    // The page itself did re-render: the outline marks the new section.
    expect(document.querySelector("[aria-current]")).toHaveTextContent("Two");
    expect(parse).not.toHaveBeenCalled();
    expect(mirror().innerHTML).toBe(before);
  });

  it("is not parsed again when unrelated layout state changes", async () => {
    await openDoc();
    parse.mockClear();
    act(() => setLayout({ projectName: "Renamed site" }));
    expect(parse).not.toHaveBeenCalled();
  });

  it("is parsed again when a linked document is renamed", async () => {
    await openDoc();
    parse.mockClear();
    act(() => setLayout({ docs: [DOCS[0], { ...DOCS[1], title: "Moved on" }] }));
    expect(parse).toHaveBeenCalledTimes(1);
    // The wikilink no longer resolves, exactly as in the reading view.
    expect(mirror().querySelector("a")).toBeNull();
    expect(mirror().querySelector("[title='Document not found: \"Target\"']")).not.toBeNull();
  });

  it("is parsed again when the content changes, but not for the history sheet", async () => {
    await openDoc();
    parse.mockClear();
    await userEvent.click(screen.getByTitle("View history"));
    const revision = await screen.findByRole("button", { name: /Ann/ });
    expect(parse).not.toHaveBeenCalled();
    await userEvent.click(revision);
    expect(await screen.findByText(OLD_CONTENT)).toBeInTheDocument();
    expect(parse.mock.calls).toEqual([[OLD_CONTENT]]);
    expect(mirror().textContent).toBe(OLD_CONTENT);
  });
});
