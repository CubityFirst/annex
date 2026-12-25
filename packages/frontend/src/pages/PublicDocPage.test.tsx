import { StrictMode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useLocation, useNavigate, type NavigateFunction } from "react-router-dom";

// The editor, the graph canvas and the scroll helper need real layout; markers
// are enough here, since these tests are about which requests the page makes.
vi.mock("@/components/wysiwyg/WysiwygEditor", () => ({
  WysiwygEditor: ({ value }: { value: string }) => <div data-testid="doc">{value}</div>,
}));
vi.mock("@/components/GraphView", () => ({ GraphView: () => <div data-testid="graph" /> }));
vi.mock("@/components/LinkedDocsPanel", () => ({ LinkedDocsPanel: () => <div data-testid="linked-docs" /> }));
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

const project = () => ({
  id: SITE, name: "Site", vanity_slug: siteSlug, home_doc_id: null, graph_enabled: graphEnabled,
  published_graph_enabled: graphEnabled, logo_square_updated_at: null, logo_wide_updated_at: null,
});
const nav = () => ({
  docs: [A, B].map(id => ({ id, slug: docSlugs[id], title: id === A ? "Alpha" : "Beta", folder_id: null, sidebar_position: null, is_home: 0 })),
  folders: [],
  files: [{ id: FILE, name: "notes.txt", mime_type: "text/plain", size: 12, folder_id: null }],
});

function respond(url: string): { status: number; body: unknown } {
  const [, site, id] = url.match(/^\/api\/public\/docs\/([^/]+)\/([^/]+)$/) ?? [];
  if (site) {
    const docId = [A, B].find(d => d === id || (docSlugs[d] !== null && docSlugs[d] === id));
    if (!docId || (site !== SITE && site !== siteSlug)) return { status: 404, body: { ok: false } };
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
