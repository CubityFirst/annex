import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
const FILE = "ffffffff-ffff-4fff-8fff-ffffffffffff";

// Mutable per test: which segments have slugs, and whether the graph is public.
let siteSlug: string | null;
let docSlugs: Record<string, string | null>;
let graphEnabled: number;
let folders: { id: string; name: string; parent_id: string | null }[];
let folderOf: Record<string, string | null>;
let otherDocs: { id: string; slug: string | null; title: string; folder_id: string | null; sidebar_position: null; is_home: number }[];
let home: string | null;
let published: boolean;
/** Whether the API knows `?open=home`; one that doesn't ignores it. */
let opensHome: boolean;
/** Requests that fail: a status, or "network". */
let failing: Record<string, number | "network">;

const project = () => ({
  id: SITE, name: "Site", vanity_slug: siteSlug, home_doc_id: home, graph_enabled: graphEnabled,
  published_graph_enabled: graphEnabled, logo_square_updated_at: null, logo_wide_updated_at: null,
});
const nav = () => ({
  docs: [A, B].map(id => ({ id, slug: docSlugs[id], title: id === A ? "Alpha" : "Beta", folder_id: folderOf[id] ?? null, sidebar_position: null, is_home: id === home ? 1 : 0 })).concat(otherDocs),
  folders: folders,
  files: [{ id: FILE, name: "notes.txt", mime_type: "text/plain", size: 12, folder_id: null }],
});

function respond(url: string): { status: number; body: unknown } {
  const [, site, id] = url.match(/^\/api\/public\/docs\/([^/]+)\/([^/]+)$/) ?? [];
  if (site) {
    const docId = [A, B].find(d => d === id || (docSlugs[d] !== null && docSlugs[d] === id));
    if (!published || !docId || (site !== SITE && site !== siteSlug)) return { status: 404, body: { ok: false } };
    return {
      status: 200,
      body: {
        ok: true,
        data: {
          doc: { id: docId, slug: docSlugs[docId], title: "Doc", display_title: null, hide_title: null, content: docId === A ? "alpha body" : "beta body", showHeading: false, showLastUpdated: false, updatedAt: "2026-01-01" },
          sitePublished: true,
          project: project(),
          ...nav(),
        },
      },
    };
  }
  if (url.endsWith("/graph")) return { status: 200, body: { ok: true, data: { nodes: [{ id: A, title: "Alpha", links: 0 }], edges: [] } } };
  if (!published) return { status: 404, body: { ok: false } };
  if (opensHome && home && url.endsWith("?open=home")) return respond(`/api/public/docs/${SITE}/${home}`);
  return { status: 200, body: { ok: true, data: { ...project(), description: "About this site", ...nav() } } };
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

function open(at: string | string[], { hostSlug, strict }: { hostSlug?: string; strict?: boolean } = {}) {
  const base = hostSlug ? "/" : "/s/:projectId";
  const tree = (
    <SiteRouteContext.Provider value={hostSlug ? { hostMode: true, slug: hostSlug } : { hostMode: false }}>
      <MemoryRouter initialEntries={[at].flat()}>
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
  folders = [];
  folderOf = {};
  otherDocs = [];
  home = null;
  published = true;
  opensHome = true;
  failing = {};
  requests = [];
  held = new Map();
  scrollToHash.mockClear();
  window.localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    requests.push(url);
    if (held.has(url)) await new Promise<void>(resolve => held.set(url, resolve));
    const failure = failing[url];
    if (failure === "network") throw new TypeError("Failed to fetch");
    if (failure) return { status: failure, ok: false, json: async () => ({ ok: false }) };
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
      "/api/public/docs/site/beta",
      "/api/public/docs/site/alpha",
      "/api/public/docs/site/beta",
    ]);
  });

  it("refetches on Back while the next page is still loading, so its late response doesn't stick", async () => {
    open("/s/site/alpha");
    await settle();
    hold("/api/public/docs/site/beta");
    await visit("/s/site/beta");
    hold("/api/public/docs/site/alpha");
    await visit(-1);
    await release("/api/public/docs/site/beta");
    await release("/api/public/docs/site/alpha");
    await settle();
    expect(path).toBe("/s/site/alpha");
    expect(docRequests()).toHaveLength(3);
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("still refetches after the redirect while another page's request is pending", async () => {
    open("/s/site");
    await settle();
    hold("/api/public/docs/site/beta");
    await visit("/s/site/beta");
    hold("/api/public/docs/site/alpha");
    await visit(`/s/site/${A}`);
    await waitFor(() => expect(path).toBe("/s/site/alpha"));
    // Beta's late response lands under alpha's URL; alpha's refetch repairs it.
    await release("/api/public/docs/site/beta");
    await release("/api/public/docs/site/alpha");
    await settle();
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("fetches the new doc when only its site segment is rewritten", async () => {
    open("/s/site/alpha");
    await settle();
    await visit(`/s/${SITE}/beta`);
    expect(path).toBe("/s/site/beta");
    expect(screen.getByTestId("doc")).toHaveTextContent("beta body");
    expect(docRequests()).toContain("/api/public/docs/site/beta");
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

  it("shows a renamed page as soon as a response has it", async () => {
    open("/s/site/alpha");
    await settle();
    folders = [{ id: "f1", name: "Guides", parent_id: null }];
    folderOf = { [A]: "f1" };
    await visit("/s/site/beta");
    expect(navRows().getByRole("button", { name: "Guides" })).toBeInTheDocument();
  });
});

const siteRequest = (site: string) => `/api/public/projects/${site}?open=home`;

describe("PublicDocPage: opening a site's root", () => {
  it.each([
    ["the vanity slug", "site", "alpha", "/s/site", "/s/site/alpha"],
    ["the site's uuid", "site", "alpha", `/s/${SITE}`, "/s/site/alpha"],
    ["a site without a slug", null, "alpha", `/s/${SITE}`, `/s/${SITE}/alpha`],
    ["a home doc without a slug", "site", null, "/s/site", `/s/site/${A}`],
  ])("opens the home doc in one request: %s", async (_name, site, doc, from, to) => {
    home = A;
    siteSlug = site;
    docSlugs[A] = doc;
    open(from);
    await waitFor(() => expect(path).toBe(to));
    await settle();
    expect(requests).toEqual([siteRequest(from.slice(3))]);
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("opens the home doc in one request on a custom domain without a hint", async () => {
    home = A;
    open("/", { hostSlug: SITE });
    await waitFor(() => expect(path).toBe("/alpha"));
    await settle();
    expect(requests).toEqual([siteRequest(SITE)]);
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("falls back to two requests with an API that doesn't know open=home", async () => {
    home = A;
    opensHome = false;
    open("/s/site");
    await waitFor(() => expect(path).toBe("/s/site/alpha"));
    await settle();
    expect(requests).toEqual([siteRequest("site"), "/api/public/docs/site/alpha"]);
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("shows the generated index in one request when there is no home doc", async () => {
    open("/s/site");
    await settle();
    expect(requests).toEqual([siteRequest("site")]);
    expect(path).toBe("/s/site");
    expect(screen.getByText("About this site")).toBeInTheDocument();
  });

  it("keeps the URL and the spinner until the doc arrives", async () => {
    home = A;
    hold(siteRequest("site"));
    open("/s/site");
    await settle();
    expect(path).toBe("/s/site");
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    await release(siteRequest("site"));
    await settle();
    expect(path).toBe("/s/site/alpha");
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("replaces the root in history", async () => {
    home = A;
    // Opens on the last entry.
    open(["/s/site/beta", "/s/site"]);
    await settle();
    expect(path).toBe("/s/site/alpha");
    await visit(-1);
    expect(path).toBe("/s/site/beta");
    await visit(1);
    expect(path).toBe("/s/site/alpha");
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("uses the loaded doc once: later visits fetch again", async () => {
    home = A;
    open("/s/site");
    await settle();
    await visit("/s/site/beta");
    await visit("/s/site/alpha");
    expect(docRequests()).toEqual(["/api/public/docs/site/beta", "/api/public/docs/site/alpha"]);
  });

  it("recovers from the not-found page in one request", async () => {
    home = A;
    open("/s/site/missing");
    await settle();
    expect(screen.getByText(/no published document exists/i)).toBeInTheDocument();
    requests = [];
    await visit("/s/site");
    expect(requests).toEqual([siteRequest("site")]);
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("isn't left on not-found by an earlier page failing meanwhile", async () => {
    home = A;
    open("/s/site/beta");
    await settle();
    hold("/api/public/docs/site/missing");
    await visit("/s/site/missing");
    hold(siteRequest("site"));
    await visit("/s/site");
    await release("/api/public/docs/site/missing");
    await settle();
    await release(siteRequest("site"));
    await settle();
    expect(path).toBe("/s/site/alpha");
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("fetches the doc again while an earlier page's request is still out", async () => {
    home = A;
    open("/s/site/alpha");
    await settle();
    hold("/api/public/docs/site/beta");
    await visit("/s/site/beta");
    hold("/api/public/docs/site/alpha");
    await visit("/s/site");
    expect(path).toBe("/s/site/alpha");
    // Beta's late response lands under alpha's URL; alpha's refetch repairs it.
    await release("/api/public/docs/site/beta");
    await release("/api/public/docs/site/alpha");
    await settle();
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("fetches the doc again if the reader opened another page meanwhile", async () => {
    home = A;
    hold(siteRequest("site"));
    open("/s/site");
    await visit("/s/site/beta");
    await release(siteRequest("site"));
    await settle();
    expect(path).toBe("/s/site/alpha");
    expect(docRequests()).toEqual(["/api/public/docs/site/beta", "/api/public/docs/site/alpha"]);
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("ends on the home doc under StrictMode's double effects", async () => {
    home = A;
    open("/s/site", { strict: true });
    await waitFor(() => expect(path).toBe("/s/site/alpha"));
    await settle();
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  // An API without open=home takes the page down the original path, so that run
  // is the reference: same URL, same history, same page, same things shown.
  const scenarios: [string, string, () => void][] = [
    ["a home doc", "/s/site", () => {}],
    ["the site's uuid", `/s/${SITE}`, () => {}],
    ["no slugs at all", `/s/${SITE}`, () => { siteSlug = null; docSlugs[A] = null; }],
    ["a hash and a query on the root URL", "/s/site?ref=x#setup", () => {}],
    ["the graph enabled", "/s/site", () => { graphEnabled = 1; }],
    ["a home doc whose slug is \"graph\"", "/s/site", () => { docSlugs[A] = "graph"; graphEnabled = 1; }],
    ["no home doc", "/s/site", () => { home = null; }],
    ["an unpublished site", "/s/site", () => { published = false; }],
    ["a home doc the API can't serve", "/s/site", () => {
      if (opensHome) failing[siteRequest("site")] = 500;
      failing["/api/public/docs/site/alpha"] = 500;
    }],
    ["a request that never connects", "/s/site", () => { failing[siteRequest("site")] = "network"; }],
  ];

  it.each(scenarios)("looks the same as before: %s", async (_name, at, arrange) => {
    const run = async (knowsOpenHome: boolean) => {
      home = A;
      opensHome = knowsOpenHome;
      arrange();
      const shown: string[] = [];
      const observer = new MutationObserver(() => {
        const text = document.body.textContent!.trim();
        if (text !== shown.at(-1)) shown.push(text);
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      open(["/s/other/start", at]);
      await settle();
      const html = document.body.innerHTML.replace(/radix-[^"]*|:r\w+:|«\w+»|_r_\w+_/g, "");
      const result = { path, html, title: document.title, shown };
      observer.disconnect();
      cleanup();
      return result;
    };
    const before = await run(false);
    const after = await run(true);
    expect(before.shown.length).toBeGreaterThan(1);
    expect(after).toEqual(before);
  });
});
