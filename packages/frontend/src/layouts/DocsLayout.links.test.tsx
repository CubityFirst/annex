import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes, useNavigate, type NavigateFunction } from "react-router-dom";

// The real layout, document page, editor and tag page: only fetch is faked, so
// each list can be held back, answered or made to fail on its own.
import { notifySiteTreeChanged } from "@/components/SidebarPageTree";
import { DocPage } from "@/pages/DocPage";
import { TagPage } from "@/pages/TagPage";
import { TestRouter } from "@/test/TestRouter";
import { DocsLayout } from "./DocsLayout";

const CONTENT = "See [[Target]], [[Guide/Nested]], [[id:t1]] and [[Gone]].";
const DOCS = [
  { id: "d1", title: "Page", folder_id: null, tags: null },
  { id: "t1", title: "Target", folder_id: null, tags: '["alpha"]' },
  { id: "n1", title: "Nested", folder_id: "f1", tags: null },
];
const FOLDERS = [{ id: "f1", name: "Guide", parent_id: null }];

type Reply = (status: number, data?: unknown) => Promise<void>;
/** List requests still waiting for an answer, oldest first, e.g. "docs p1". */
let waiting: { key: string; reply: Reply; drop: () => Promise<void> }[];
let requests: string[];
let go: NavigateFunction;

const json = (status: number, data: unknown) => new Response(JSON.stringify({ ok: status < 400, data }), { status });

async function next(key: string) {
  await waitFor(() => expect(waiting.map(w => w.key)).toContain(key));
  return waiting.splice(waiting.findIndex(w => w.key === key), 1)[0];
}
const answer = async (key: string, data: unknown) => (await next(key)).reply(200, data);

function Nav() {
  go = useNavigate();
  return null;
}
function open(path: string) {
  render(
    <TestRouter initialEntries={[path]}>
      <Nav />
      <Routes>
        <Route element={<DocsLayout />}>
          <Route path="/projects/:projectId/docs/:docId" element={<DocPage />} />
          <Route path="/projects/:projectId/tags/:tag" element={<TagPage />} />
        </Route>
      </Routes>
    </TestRouter>,
  );
}

/** How a link looks in one copy of the document: its address, "plain" or "struck". */
function look(root: Element | null, text: string): string {
  const el = [...(root?.querySelectorAll("a, span") ?? [])].find(e => e.textContent === text && !e.querySelector("a, span"));
  if (!el) return "absent";
  if (el.tagName === "A") return el.getAttribute("href")!;
  if (el.closest(".cm-wikilink-broken, .line-through, [title^='Document not found']")) return "struck";
  return el.closest("[title], [class*='cursor'], .cm-link") ? "odd" : "plain";
}
/** The print copy is only built while Export PDF is open. */
async function openPrintCopy() {
  if (document.querySelector(".pdf-print-mirror")) return;
  await userEvent.click(await screen.findByRole("button", { name: /more/i }));
  await userEvent.click(await screen.findByRole("menuitem", { name: /pdf/i }));
}
async function expectLinks(expected: Record<string, string>) {
  await openPrintCopy();
  await waitFor(() => {
    for (const root of [".cm-content", ".pdf-print-mirror"]) {
      const el = document.querySelector(root);
      expect({ root, ...Object.fromEntries(Object.keys(expected).map(t => [t, look(el, t)])) }).toEqual({ root, ...expected });
    }
  });
}
const PLAIN = { "Target": "plain", "Guide/Nested": "plain", "id:t1": "plain", "Gone": "plain" };
const LOADED = { "Target": "/projects/p1/docs/t1", "Guide/Nested": "/projects/p1/docs/n1", "id:t1": "/projects/p1/docs/t1", "Gone": "struck" };
const ALL_STRUCK = { "Target": "struck", "Guide/Nested": "struck", "id:t1": "struck", "Gone": "struck" };

beforeEach(() => {
  waiting = [];
  requests = [];
  window.localStorage.setItem("token", "jwt");
  vi.stubGlobal("fetch", (input: string) => {
    const url = new URL(input, "http://localhost");
    const site = url.searchParams.get("projectId");
    const list = url.pathname.match(/^\/api\/(docs|folders)$/)?.[1];
    if (list) {
      const key = `${list} ${site}`;
      requests.push(key);
      return new Promise<Response>((resolve, reject) => {
        waiting.push({
          key,
          reply: (status, data) => act(async () => resolve(json(status, data))),
          drop: () => act(async () => reject(new TypeError("Failed to fetch"))),
        });
      });
    }
    const id = url.pathname.match(/^\/api\/docs\/([^/]+)$/)?.[1];
    if (id) return Promise.resolve(json(200, { id, title: "Page", content: CONTENT, folder_id: null, updated_at: "2026-01-01T00:00:00Z", published_at: null, show_heading: 1, show_last_updated: 1, myRole: "viewer" }));
    if (url.pathname === "/api/projects" || url.pathname === "/api/files") return Promise.resolve(json(200, []));
    return Promise.resolve(json(404, undefined));
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("wikilinks while the site's lists load", () => {
  it("are plain text until each list they need has arrived", async () => {
    open("/projects/p1/docs/d1");
    await expectLinks(PLAIN);
    await answer("docs p1", DOCS);
    await expectLinks({ ...LOADED, "Guide/Nested": "plain" });
    await answer("folders p1", FOLDERS);
    await expectLinks(LOADED);
    expect(requests).toEqual(["docs p1", "folders p1"]);
  });

  it("stay plain when only the folders have arrived", async () => {
    open("/projects/p1/docs/d1");
    await answer("folders p1", FOLDERS);
    await expectLinks(PLAIN);
  });

  it("are struck through once an empty site's lists have arrived", async () => {
    open("/projects/p1/docs/d1");
    await expectLinks(PLAIN);
    await answer("docs p1", []);
    await expectLinks({ ...ALL_STRUCK, "Guide/Nested": "plain" });
    await answer("folders p1", []);
    await expectLinks(ALL_STRUCK);
  });

  it.each(["a 500", "a dropped connection"])("stay plain after %s, until a refresh works", async kind => {
    open("/projects/p1/docs/d1");
    const fail = async (key: string) => {
      const request = await next(key);
      await (kind === "a 500" ? request.reply(500) : request.drop());
    };
    await fail("docs p1");
    await fail("folders p1");
    await expectLinks(PLAIN);

    act(() => notifySiteTreeChanged());
    await answer("docs p1", DOCS);
    await answer("folders p1", FOLDERS);
    await expectLinks(LOADED);

    // A failed refresh keeps what was already known.
    act(() => notifySiteTreeChanged());
    await fail("docs p1");
    await fail("folders p1");
    await expectLinks(LOADED);
  });

  it("start again on another site, and ignore the old site's late answer", async () => {
    open("/projects/p1/docs/d1");
    await answer("docs p1", DOCS);
    await answer("folders p1", FOLDERS);
    await expectLinks(LOADED);
    act(() => notifySiteTreeChanged());
    const lateDocs = await next("docs p1");
    const lateFolders = await next("folders p1");

    await act(async () => go("/projects/p2/docs/d9"));
    await expectLinks(PLAIN);
    await lateDocs.reply(200, DOCS);
    await lateFolders.reply(200, FOLDERS);
    await expectLinks(PLAIN);

    await answer("docs p2", [{ id: "t2", title: "Target", folder_id: null }]);
    await answer("folders p2", []);
    await expectLinks({ ...ALL_STRUCK, "Target": "/projects/p2/docs/t2" });
  });
});

describe("tag page while the docs list loads", () => {
  const none = () => screen.queryByText(/no documents found/i);

  it("says it is loading, then lists the documents", async () => {
    open("/projects/p1/tags/alpha");
    expect(await screen.findByText("Loading documents…")).toBeInTheDocument();
    expect(none()).toBeNull();
    await answer("docs p1", DOCS);
    expect(screen.getByText(/1 document tagged/)).toBeInTheDocument();
    expect(screen.queryByText("Loading documents…")).toBeNull();
  });

  it("says there are none only once an empty list has arrived", async () => {
    open("/projects/p1/tags/alpha");
    expect(none()).toBeNull();
    await answer("docs p1", []);
    expect(none()).toBeInTheDocument();
  });

  it("says it couldn't load after a failure, until a refresh works", async () => {
    open("/projects/p1/tags/alpha");
    await (await next("docs p1")).drop();
    expect(screen.getByText(/couldn't load documents/i)).toBeInTheDocument();
    expect(screen.queryByText("Loading documents…")).toBeNull();
    expect(none()).toBeNull();

    act(() => notifySiteTreeChanged());
    await answer("docs p1", DOCS);
    expect(screen.getByText(/1 document tagged/)).toBeInTheDocument();
    expect(screen.queryByText(/couldn't load/i)).toBeNull();
  });

  it("doesn't carry a failure over to another site", async () => {
    open("/projects/p1/tags/alpha");
    await (await next("docs p1")).reply(500);
    expect(screen.getByText(/couldn't load documents/i)).toBeInTheDocument();
    await act(async () => go("/projects/p2/tags/alpha"));
    expect(screen.getByText("Loading documents…")).toBeInTheDocument();
  });
});
