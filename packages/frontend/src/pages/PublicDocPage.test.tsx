import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useLocation, useNavigate, type NavigateFunction } from "react-router-dom";

// The editor, the graph canvas and the scroll helper need real layout; markers
// are enough here, since these tests are about which requests the page makes.
vi.mock("@/components/wysiwyg/WysiwygEditor", () => ({
  WysiwygEditor: ({ value }: { value: string }) => <div data-testid="doc">{value}</div>,
}));
vi.mock("@/components/GraphView", () => ({ GraphView: () => <div data-testid="graph" /> }));
vi.mock("@/components/LinkedDocsPanel", () => ({ LinkedDocsPanel: () => <div data-testid="linked-docs" /> }));
// Counts how often each nav row is drawn: every page row has this icon.
const drawn = vi.hoisted(() => ({ rows: 0 }));
vi.mock("lucide-react", async original => ({
  ...(await original<typeof import("lucide-react")>()),
  FileText: () => { drawn.rows++; return <svg data-testid="page-icon" />; },
}));
const scrollToHash = vi.fn();
vi.mock("@/hooks/useScrollToHeading", () => ({ useScrollToHeading: () => scrollToHash }));

import { SiteRouteContext } from "@/lib/siteUrl";
import { PublicDocPage } from "./PublicDocPage";

const SITE = "11111111-1111-4111-8111-111111111111";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OTHER_SITE = "22222222-2222-4222-8222-222222222222";
const FILE = "ffffffff-ffff-4fff-8fff-ffffffffffff";

// Mutable per test: which segments have slugs, and whether the graph is public.
let siteSlug: string | null;
let docSlugs: Record<string, string | null>;
let graphEnabled: number;
let homeDoc: string | null;
let sitePublished: boolean;
/** The one page published on its own when the site isn't. */
let soloDoc: string | null;
/** An API from before `nav=0`. */
let oldApi: boolean;
let offline: boolean;
let folders: { id: string; name: string; parent_id: string | null }[];
let folderOf: Record<string, string | null>;
let otherDocs: { id: string; slug: string | null; title: string; folder_id: string | null; sidebar_position: null; is_home: number }[];

const project = () => ({
  id: SITE, name: "Site", vanity_slug: siteSlug, home_doc_id: homeDoc, graph_enabled: graphEnabled,
  published_graph_enabled: graphEnabled, logo_square_updated_at: null, logo_wide_updated_at: null,
});
/** A second site with one page, at the same address scheme. */
function otherSite(url: string) {
  const doc = { id: "other-page", slug: null, title: "Elsewhere", folder_id: null, sidebar_position: null, is_home: 0 };
  return { status: 200, body: { ok: true, data: {
    doc: { ...doc, display_title: null, hide_title: null, content: "other body", showHeading: false, showLastUpdated: false, updatedAt: "2026-01-01" },
    sitePublished: true,
    project: { ...project(), id: OTHER_SITE, name: "Other site", vanity_slug: null },
    ...(url.endsWith("?nav=0") ? { docs: null, folders: null, files: null } : { docs: [doc], folders: [], files: [] }),
  } } };
}
const nav = () => ({
  docs: [A, B].map(id => ({ id, slug: docSlugs[id], title: id === A ? "Alpha" : "Beta", folder_id: folderOf[id] ?? null, sidebar_position: null, is_home: id === homeDoc ? 1 : 0 })).concat(otherDocs),
  folders: folders,
  files: [{ id: FILE, name: "notes.txt", mime_type: "text/plain", size: 12, folder_id: null }],
});

function respond(url: string): { status: number; body: unknown } {
  const [, site, id] = url.match(/^\/api\/public\/docs\/([^/]+)\/([^/?]+)/) ?? [];
  if (offline) throw new TypeError("Failed to fetch");
  if (site === OTHER_SITE) return otherSite(url);
  if (!sitePublished && (!site || id !== soloDoc)) return { status: 404, body: { ok: false } };
  if (site) {
    const docId = [A, B].find(d => d === id || (docSlugs[d] !== null && docSlugs[d] === id));
    if (!docId || (site !== SITE && site !== siteSlug)) return { status: 404, body: { ok: false } };
    return {
      status: 200,
      body: {
        ok: true,
        data: {
          doc: { id: docId, slug: docSlugs[docId], title: docId === A ? "Alpha" : "Beta", display_title: null, hide_title: null, content: docId === A ? "alpha body" : "beta body", showHeading: false, showLastUpdated: false, updatedAt: "2026-01-01" },
          sitePublished,
          project: project(),
          ...(!sitePublished || (url.endsWith("?nav=0") && !oldApi) ? { docs: null, folders: null, files: null } : nav()),
        },
      },
    };
  }
  if (url.endsWith("/graph")) return { status: 200, body: { ok: true, data: { nodes: [{ id: A, title: "Alpha", links: 0 }], edges: [] } } };
  return { status: 200, body: { ok: true, data: { ...project(), ...nav() } } };
}

let requests: string[];
/** URLs whose response waits until the matching release() call. */
let held: Map<string, () => void>;
const hold = (url: string) => held.set(url, () => {});
const release = (url: string) => act(async () => { held.get(url)!(); });

const docRequests = () => requests.filter(u => u.startsWith("/api/public/docs/"));
const graphRequests = () => requests.filter(u => u.endsWith("/graph"));

let path: string;
let go: NavigateFunction;
function Probe() {
  const location = useLocation();
  path = location.pathname + location.hash;
  go = useNavigate();
  return null;
}

function open(at: string, { hostSlug, strict }: { hostSlug?: string; strict?: boolean } = {}) {
  const base = hostSlug ? "/" : "/s/:projectId";
  const tree = (
    <SiteRouteContext.Provider value={hostSlug ? { hostMode: true, slug: hostSlug } : { hostMode: false }}>
      <MemoryRouter initialEntries={[at]}>
        <Probe />
        <Routes>
          <Route path={base} element={<PublicDocPage />} />
          <Route path={hostSlug ? "/:docId" : `${base}/:docId`} element={<PublicDocPage />} />
        </Routes>
      </MemoryRouter>
    </SiteRouteContext.Provider>
  );
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}

/** Let any request the page is still going to make go out and settle. */
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });
const visit = async (to: string | number) => {
  await act(async () => { if (typeof to === "number") go(to); else go(to); });
  await settle();
};

beforeEach(() => {
  siteSlug = "site";
  docSlugs = { [A]: "alpha", [B]: "beta" };
  graphEnabled = 0;
  homeDoc = null;
  sitePublished = true;
  soloDoc = null;
  oldApi = false;
  offline = false;
  folders = [];
  folderOf = {};
  otherDocs = [];
  requests = [];
  held = new Map();
  scrollToHash.mockClear();
  window.localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    requests.push(url);
    if (held.has(url)) await new Promise<void>(resolve => held.set(url, resolve));
    const { status, body } = respond(url);
    return { status, ok: status === 200, json: async () => body };
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("PublicDocPage: opening a page by its uuid", () => {
  it.each([
    ["the site segment", "site", null, `/s/${SITE}/${A}`, `/s/site/${A}`],
    ["the doc segment", null, "alpha", `/s/${SITE}/${A}`, `/s/${SITE}/alpha`],
    ["both segments", "site", "alpha", `/s/${SITE}/${A}`, "/s/site/alpha"],
    ["the site segment of a slugged doc", "site", "alpha", `/s/${SITE}/alpha`, "/s/site/alpha"],
  ])("fetches the doc once when a slug replaces %s", async (_name, site, doc, from, to) => {
    siteSlug = site;
    docSlugs[A] = doc;
    open(from);
    await waitFor(() => expect(path).toBe(to));
    await settle();
    expect(docRequests()).toEqual([from.replace("/s/", "/api/public/docs/")]);
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("fetches the doc once on a custom domain", async () => {
    open(`/${A}`, { hostSlug: "site" });
    await waitFor(() => expect(path).toBe("/alpha"));
    await settle();
    expect(docRequests()).toEqual([`/api/public/docs/site/${A}`]);
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("keeps the hash and scrolls to it", async () => {
    open(`/s/${SITE}/${A}#setup`);
    await waitFor(() => expect(path).toBe("/s/site/alpha#setup"));
    await settle();
    expect(docRequests()).toHaveLength(1);
    expect(scrollToHash).toHaveBeenLastCalledWith("setup");
  });

  it("ends on the right page under StrictMode's double effects", async () => {
    open(`/s/${SITE}/${A}`, { strict: true });
    await waitFor(() => expect(path).toBe("/s/site/alpha"));
    await settle();
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
    await visit("/s/site/beta");
    expect(screen.getByTestId("doc")).toHaveTextContent("beta body");
  });

  it("requests the graph once", async () => {
    graphEnabled = 1;
    open(`/s/${SITE}/${A}`);
    await waitFor(() => expect(path).toBe("/s/site/alpha"));
    await settle();
    expect(graphRequests()).toHaveLength(1);
    expect(await screen.findByTestId("linked-docs")).toBeInTheDocument();
  });
});

describe("PublicDocPage: everything else still fetches", () => {
  it("fetches again on every later navigation, including Back and forward", async () => {
    open(`/s/${SITE}/${A}`);
    await waitFor(() => expect(path).toBe("/s/site/alpha"));
    await visit("/s/site/beta");
    expect(screen.getByTestId("doc")).toHaveTextContent("beta body");
    await visit(-1);
    expect(path).toBe("/s/site/alpha");
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
    await visit(1);
    expect(screen.getByTestId("doc")).toHaveTextContent("beta body");
    expect(docRequests()).toEqual([
      `/api/public/docs/${SITE}/${A}`,
      "/api/public/docs/site/beta?nav=0",
      "/api/public/docs/site/alpha?nav=0",
      "/api/public/docs/site/beta?nav=0",
    ]);
  });

  it("refetches on Back while the next page is still loading, so its late response doesn't stick", async () => {
    open("/s/site/alpha");
    await settle();
    hold("/api/public/docs/site/beta?nav=0");
    await visit("/s/site/beta");
    hold("/api/public/docs/site/alpha?nav=0");
    await visit(-1);
    await release("/api/public/docs/site/beta?nav=0");
    await release("/api/public/docs/site/alpha?nav=0");
    await settle();
    expect(path).toBe("/s/site/alpha");
    expect(docRequests()).toHaveLength(3);
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("still refetches after the redirect while another page's request is pending", async () => {
    open("/s/site");
    await settle();
    hold("/api/public/docs/site/beta?nav=0");
    await visit("/s/site/beta");
    hold("/api/public/docs/site/alpha?nav=0");
    await visit(`/s/site/${A}`);
    await waitFor(() => expect(path).toBe("/s/site/alpha"));
    // Beta's late response lands under alpha's URL; alpha's refetch repairs it.
    await release("/api/public/docs/site/beta?nav=0");
    await release("/api/public/docs/site/alpha?nav=0");
    await settle();
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("fetches the new doc when only its site segment is rewritten", async () => {
    open("/s/site/alpha");
    await settle();
    await visit(`/s/${SITE}/beta`);
    expect(path).toBe("/s/site/beta");
    expect(screen.getByTestId("doc")).toHaveTextContent("beta body");
    expect(docRequests()).toContain("/api/public/docs/site/beta?nav=0");
  });

  it("shows the 404 page for an unknown doc, and recovers on Back", async () => {
    open("/s/site/alpha");
    await settle();
    await visit("/s/site/missing");
    expect(screen.getByText(/no published document exists/i)).toBeInTheDocument();
    await visit(-1);
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("opens a file by id and canonicalises only the site segment", async () => {
    open(`/s/${SITE}/${FILE}`);
    await waitFor(() => expect(path).toBe(`/s/site/${FILE}`));
    await settle();
    expect(screen.getByRole("heading", { name: "notes.txt" })).toBeInTheDocument();
    expect(docRequests()).toHaveLength(2);
  });

  it("opens the graph view, then a doc from it", async () => {
    graphEnabled = 1;
    open(`/s/${SITE}/graph`);
    await waitFor(() => expect(path).toBe("/s/site/graph"));
    await settle();
    expect(screen.getByTestId("graph")).toBeInTheDocument();
    expect(docRequests()).toEqual([]);
    await visit("/s/site/beta");
    expect(screen.getByTestId("doc")).toHaveTextContent("beta body");
  });

  it("still runs the graph view's own checks when a doc's slug is \"graph\"", async () => {
    docSlugs[A] = "graph";
    open(`/s/site/${A}`);
    await waitFor(() => expect(path).toBe("/s/site/graph"));
    await settle();
    // The graph isn't published here, so its route is a 404.
    expect(screen.getByText(/no published document exists/i)).toBeInTheDocument();
  });
});

describe("PublicDocPage: the nav while moving between pages", () => {
  const navRows = () => within(document.querySelector("aside nav") as HTMLElement);
  const openRow = () => document.querySelector('aside nav [aria-current="page"]')?.textContent;

  it("redraws only the rows that change", async () => {
    folders = [{ id: "f1", name: "Guides", parent_id: null }];
    otherDocs = [null, null, "f1"].map((folder_id, i) => ({ id: `other-${i}`, slug: null, title: `Other ${i}`, folder_id, sidebar_position: null, is_home: 0 }));
    open("/s/site/alpha");
    await settle();
    expect(openRow()).toBe("Alpha");
    drawn.rows = 0;
    await visit("/s/site/beta");
    expect(openRow()).toBe("Beta");
    expect(drawn.rows).toBe(2);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" })); });
    expect(drawn.rows).toBe(2);
  });

  it("keeps folders as the reader left them, and marks the page inside one", async () => {
    folders = [{ id: "f1", name: "Guides", parent_id: null }, { id: "f2", name: "Deep", parent_id: "f1" }, { id: "f3", name: "Other", parent_id: null }];
    folderOf = { [A]: "f3", [B]: "f2" };
    open("/s/site/alpha");
    await settle();
    await act(async () => { fireEvent.click(navRows().getByRole("button", { name: "Other" })); });
    await visit("/s/site/beta");
    expect(navRows().getByRole("button", { name: "Other" })).toHaveAttribute("aria-expanded", "false");
    expect(navRows().queryByText("Alpha")).toBeNull();
    expect(openRow()).toBe("Beta");
    await act(async () => { fireEvent.click(navRows().getByRole("button", { name: "Other" })); });
    expect(openRow()).toBe("Beta");
    await visit("/s/site/alpha");
    expect(openRow()).toBe("Alpha");
    expect(document.querySelectorAll('aside nav [aria-current="page"]')).toHaveLength(1);
  });

  it("opens a page on a plain click and leaves modified clicks to the browser", async () => {
    open("/s/site/alpha");
    await settle();
    const beta = () => navRows().getByRole("link", { name: "Beta" });
    for (const mod of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) {
      // true: nobody called preventDefault, so the browser handles it.
      await act(async () => { expect(fireEvent.click(beta(), mod)).toBe(true); });
    }
    expect(path).toBe("/s/site/alpha");
    await act(async () => { expect(fireEvent.click(beta())).toBe(false); });
    await settle();
    expect(path).toBe("/s/site/beta");
    expect(screen.getByTestId("doc")).toHaveTextContent("beta body");
    // Clicking the open page again adds no history entry.
    await act(async () => { fireEvent.click(beta()); });
    await visit(-1);
    expect(path).toBe("/s/site/alpha");
  });

});

describe("PublicDocPage: asking for the nav once", () => {
  const navText = () => document.querySelector("aside nav")?.textContent;
  const siteRequests = () => requests.filter(u => u.startsWith("/api/public/projects/"));
  const addGamma = () => { otherDocs = [{ id: "gamma", slug: null, title: "Gamma", folder_id: null, sidebar_position: null, is_home: 0 }]; };
  afterEach(() => { vi.useRealTimers(); });

  it("keeps the nav, breadcrumb and next page while only pages are fetched", async () => {
    open("/s/site/alpha");
    await settle();
    const before = navText();
    await visit("/s/site/beta");
    expect(navText()).toBe(before);
    expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toHaveTextContent("Beta");
    expect(screen.getByRole("button", { name: /Previous/ })).toHaveTextContent("Alpha");
    expect(siteRequests()).toEqual([]);
  });

  it("uses the nav an older API still sends", async () => {
    oldApi = true;
    open("/s/site/alpha");
    await settle();
    addGamma();
    await visit("/s/site/beta");
    expect(navText()).toContain("Gamma");
    expect(siteRequests()).toEqual([]);
  });

  it("fetches the nav again when the page it opened is new, renamed or re-slugged in it", async () => {
    docSlugs[B] = null;
    open("/s/site/alpha");
    await settle();
    addGamma();
    docSlugs[B] = "beta-new";
    await visit("/s/site/beta-new");
    expect(siteRequests()).toEqual([`/api/public/projects/${SITE}`]);
    expect(navText()).toContain("Gamma");
    expect(document.querySelector('aside nav [aria-current="page"]')).toHaveAttribute("href", "/s/site/beta-new");
    await visit("/s/site/alpha");
    expect(siteRequests()).toHaveLength(1);
  });

  it("fetches the nav again when the site's home page changes", async () => {
    open("/s/site/alpha");
    await settle();
    homeDoc = B;
    await visit("/s/site/beta");
    expect(screen.getAllByRole("link", { name: "Site home" })[0]).toHaveAttribute("href", "/s/site/beta");
  });

  it("refreshes an old nav in the background, once, without moving the reader", async () => {
    open("/s/site/alpha");
    await settle();
    addGamma();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 4 * 60_000 });
    await visit("/s/site/beta");
    expect(navText()).not.toContain("Gamma");
    vi.setSystemTime(Date.now() + 2 * 60_000);
    hold(`/api/public/projects/${SITE}`);
    await visit("/s/site/alpha#setup");
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
    const scrolls = scrollToHash.mock.calls.length;
    await release(`/api/public/projects/${SITE}`);
    expect(navText()).toContain("Gamma");
    expect(scrollToHash).toHaveBeenCalledTimes(scrolls);
    await visit("/s/site/beta");
    expect(siteRequests()).toHaveLength(1);
  });

  it("tries again on the next move when a refresh fails", async () => {
    open("/s/site/alpha");
    await settle();
    addGamma();
    homeDoc = B;
    hold(`/api/public/projects/${SITE}`);
    await visit("/s/site/beta");
    offline = true;
    await release(`/api/public/projects/${SITE}`);
    expect(navText()).not.toContain("Gamma");
    offline = false;
    held.clear();
    await visit("/s/site/alpha");
    expect(navText()).toContain("Gamma");
  });

  it("drops a page from the nav once its link turns out to be dead", async () => {
    addGamma();
    open("/s/site/alpha");
    await settle();
    otherDocs = [];
    await visit("/s/site/gamma");
    expect(screen.getByText(/no published document exists/i)).toBeInTheDocument();
    await visit(-1);
    expect(navText()).not.toContain("Gamma");
  });

  it("recovers from a connection that drops during a page move", async () => {
    open("/s/site/alpha");
    await settle();
    offline = true;
    await visit("/s/site/beta");
    expect(screen.getByText(/no published document exists/i)).toBeInTheDocument();
    offline = false;
    await visit(-1);
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
    expect(navText()).toContain("Beta");
  });

  it("shows nothing of a site that was unpublished meanwhile", async () => {
    open("/s/site/alpha");
    await settle();
    sitePublished = false;
    await visit("/s/site/beta");
    expect(screen.getByText(/no published document exists/i)).toBeInTheDocument();
    expect(document.querySelector("aside")).toBeNull();
  });

  it("drops the nav when only the page itself is still published, and gets it back later", async () => {
    open("/s/site/alpha");
    await settle();
    sitePublished = false;
    soloDoc = "beta";
    await visit("/s/site/beta");
    expect(screen.getByTestId("doc")).toHaveTextContent("beta body");
    expect(document.querySelector("aside nav")).toBeNull();
    expect(screen.queryByText("Alpha")).toBeNull();
    sitePublished = true;
    await visit("/s/site/alpha");
    expect(navText()).toContain("Beta");
    expect(docRequests().at(-1)).toBe("/api/public/docs/site/alpha");
  });

  it("asks for the other site's nav when the reader switches site, and back", async () => {
    siteSlug = null;
    open(`/s/${SITE}/alpha`);
    await settle();
    await visit(`/s/${OTHER_SITE}/other-page`);
    expect(navText()).toBe("Elsewhere");
    await visit(`/s/${SITE}/beta`);
    expect(navText()).toBe("AlphaBetanotes.txt");
    expect(docRequests().slice(1)).toEqual([`/api/public/docs/${OTHER_SITE}/other-page`, `/api/public/docs/${SITE}/beta`]);
  });

  it("keeps the right nav when a slow page of the last site arrives late", async () => {
    siteSlug = null;
    open(`/s/${SITE}/alpha`);
    await settle();
    hold(`/api/public/docs/${SITE}/beta?nav=0`);
    await visit(`/s/${SITE}/beta`);
    await visit(`/s/${OTHER_SITE}/other-page`);
    await release(`/api/public/docs/${SITE}/beta?nav=0`);
    // Which page wins is as before; the nav has to belong to it.
    const shown = screen.getByTestId("doc").textContent;
    expect(navText()).toBe(shown === "beta body" ? "AlphaBetanotes.txt" : "Elsewhere");
  });
});
