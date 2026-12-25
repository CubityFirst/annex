import { StrictMode } from "react";
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from "react-router-dom";

// The editor and the graph canvas need real layout; markers are enough here,
// since these tests are about which requests the root of a custom domain makes
// and where the visitor ends up.
vi.mock("@/components/wysiwyg/WysiwygEditor", () => ({
  WysiwygEditor: ({ value }: { value: string }) => <div data-testid="doc">{value}</div>,
}));
vi.mock("@/components/GraphView", () => ({ GraphView: () => <div data-testid="graph" /> }));
vi.mock("@/components/LinkedDocsPanel", () => ({ LinkedDocsPanel: () => null }));

import { CustomDomainApp } from "./CustomDomainApp";
import { PublicDocPage } from "./lazyPages";

const SITE = "11111111-1111-4111-8111-111111111111";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const BODY: Record<string, string> = { [A]: "alpha body", [B]: "beta body" };

const HOST = `/api/public/site-by-host?host=${window.location.hostname}`;
// Answered with the plain site payload, as an API without `open=home` does.
const PROJECT = "/api/public/projects/site?open=home";
const PROJECT_BY_ID = `/api/public/projects/${SITE}`;
const doc = (seg: string) => `/api/public/docs/site/${seg}`;
/** The same page asked for without the nav, once the site's nav is loaded. */
const page = (seg: string) => `${doc(seg)}?nav=0`;

/** The site as it is now, and what the cached host lookup says about it. */
interface Site {
  hint: string | null;
  home: string | null;
  slugs: Record<string, string | null>;
  docs: string[];
  published: boolean;
  /** Docs published on their own: served even when the site isn't. */
  solo: string[];
  /** Doc segments whose request fails: a status, or "network". */
  failing: Record<string, number | "network">;
}
let site: Site;

function respond(url: string): { status: number; body: unknown } {
  const missing = { status: 404, body: { ok: false } };
  if (url === HOST) return { status: 200, body: { ok: true, data: { projectId: SITE, vanitySlug: "site", name: "Site", homeDocId: site.hint } } };
  const project = {
    id: SITE, name: "Site", vanity_slug: "site", home_doc_id: site.home, graph_enabled: 0,
    published_graph_enabled: 0, logo_square_updated_at: null, logo_wide_updated_at: null,
  };
  const nav = {
    docs: site.docs.map(id => ({ id, slug: site.slugs[id] ?? null, title: id === A ? "Alpha" : "Beta", folder_id: null, sidebar_position: null, is_home: id === site.home ? 1 : 0 })),
    folders: [], files: [],
  };
  if (url === PROJECT || url === PROJECT_BY_ID) return site.published ? { status: 200, body: { ok: true, data: { ...project, description: "About this site", ...nav } } } : missing;
  const seg = url.match(/^\/api\/public\/docs\/site\/([^/?]+)/)?.[1];
  const id = site.docs.find(d => d === seg || (site.slugs[d] && site.slugs[d] === seg));
  if (!id || !(site.published || site.solo.includes(id))) return missing;
  return {
    status: 200,
    body: { ok: true, data: {
      doc: { id, slug: site.slugs[id] ?? null, title: id === A ? "Alpha" : "Beta", display_title: null, hide_title: null, content: BODY[id], showHeading: true, showLastUpdated: false, updatedAt: "2026-01-01" },
      sitePublished: site.published, project,
      ...(site.published && !url.endsWith("?nav=0") ? nav : { docs: null, folders: null, files: null }),
    } },
  };
}

let requests: string[];
/** URLs whose response waits until release(). */
let held: Map<string, () => void>;
const hold = (url: string) => held.set(url, () => {});
const release = (url: string) => act(async () => { held.get(url)!(); held.delete(url); });

let path: string;
let go: NavigateFunction;
function Probe() {
  const location = useLocation();
  path = location.pathname + location.search + location.hash;
  go = useNavigate();
  return null;
}

/** Everything the visitor was shown, in order. */
let shown: string[];
let observer: MutationObserver | undefined;

const settle = () => act(async () => { await new Promise(r => setTimeout(r, 30)); });
const visit = async (to: string | number) => {
  await act(async () => { if (typeof to === "number") go(to); else go(to); });
  await settle();
};

async function open(entries: string[] = ["/"], { strict, at }: { strict?: boolean; at?: number } = {}) {
  const tree = (
    <MemoryRouter initialEntries={entries} initialIndex={at}>
      <Probe />
      <CustomDomainApp />
    </MemoryRouter>
  );
  const container = document.body.appendChild(document.createElement("div"));
  shown = [];
  observer = new MutationObserver(() => {
    const text = container.textContent!.trim();
    if (text !== shown.at(-1)) shown.push(text);
  });
  observer.observe(container, { childList: true, subtree: true, characterData: true });
  render(strict ? <StrictMode>{tree}</StrictMode> : tree, { container });
  await settle();
}

// main.tsx loads the page's code before the first render.
beforeAll(() => PublicDocPage.preload());

beforeEach(() => {
  site = { hint: A, home: A, slugs: { [A]: null, [B]: "beta" }, docs: [A, B], published: true, solo: [], failing: {} };
  requests = [];
  held = new Map();
  window.localStorage.clear();
  // The toaster asks for the colour scheme; jsdom has no matchMedia.
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    requests.push(url);
    if (held.has(url)) await new Promise<void>(resolve => held.set(url, resolve));
    const failure = site.failing[url.split("/").at(-1)!.split("?")[0]];
    if (failure === "network") throw new TypeError("Failed to fetch");
    if (failure) return { status: failure, ok: false, json: async () => { throw new SyntaxError("not JSON"); } };
    const { status, body } = respond(url);
    return { status, ok: status === 200, json: async () => body };
  }));
});
afterEach(() => {
  observer?.disconnect();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("CustomDomainApp: landing on the root", () => {
  it("opens the home doc in two requests", async () => {
    await open();
    expect(requests).toEqual([HOST, doc(A)]);
    expect(path).toBe(`/${A}`);
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("opens a home doc that has a slug in two requests, at its slug", async () => {
    site.slugs[A] = "alpha";
    await open();
    expect(requests).toEqual([HOST, doc(A)]);
    expect(path).toBe("/alpha");
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("never shows the old home doc after the home moved", async () => {
    site.home = B;
    await open();
    expect(requests).toEqual([HOST, doc(A), PROJECT, doc("beta")]);
    expect(path).toBe("/beta");
    expect(shown.join()).not.toContain("alpha body");
    expect(screen.getByTestId("doc")).toHaveTextContent("beta body");
  });

  it("asks the project when the hinted doc is gone", async () => {
    site.docs = [B];
    site.home = B;
    await open();
    expect(requests).toEqual([HOST, doc(A), PROJECT, doc("beta")]);
    expect(screen.getByTestId("doc")).toHaveTextContent("beta body");
  });

  it("shows the generated index when the site has no home doc", async () => {
    site.hint = site.home = null;
    await open();
    expect(requests).toEqual([HOST, PROJECT]);
    expect(path).toBe("/");
    expect(screen.getByText("About this site")).toBeInTheDocument();
  });

  it("keeps the project request for the ?__site= dev override", async () => {
    window.history.replaceState(null, "", "/?__site=site");
    await open();
    expect(requests).toEqual([PROJECT, doc(A)]);
    expect(path).toBe(`/${A}`);
  });

  it("leaves the URL and the spinner alone until the doc arrives", async () => {
    hold(doc(A));
    await open();
    expect(path).toBe("/");
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    await release(doc(A));
    await settle();
    expect(path).toBe(`/${A}`);
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("ends on the home doc under StrictMode's double effects", async () => {
    site.slugs[A] = "alpha";
    hold(doc(A));
    await open(["/"], { strict: true });
    expect(path).toBe("/alpha");
    await release(doc(A));
    await settle();
    expect(path).toBe("/alpha");
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
    // The late first response must not be replayed as a later page's content.
    requests = [];
    await visit("/beta");
    await visit("/alpha");
    expect(requests).toEqual([page("beta"), page("alpha")]);
  });
});

// Without a hint the page takes the original three-request path, so that run is
// the reference: same URL, same history, same page, same things shown on the way.
describe("CustomDomainApp: the hint changes nothing a visitor can see", () => {
  const scenarios: [string, string, () => void][] = [
    ["a home doc", "/", () => {}],
    ["a home doc with a slug", "/", () => { site.slugs[A] = "alpha"; }],
    ["a hash and a query on the root URL", "/?ref=x#setup", () => { site.slugs[A] = "alpha"; }],
    ["a home that moved to another doc", "/", () => { site.home = B; }],
    ["a home that was switched off", "/", () => { site.home = null; }],
    ["a home doc that was deleted", "/", () => { site.home = null; site.docs = [B]; }],
    ["a home doc whose slug is \"graph\"", "/", () => { site.slugs[A] = "graph"; }],
    ["a home doc the API can't serve", "/", () => { site.failing[A] = 500; }],
    ["a home doc request that never connects", "/", () => { site.failing[A] = "network"; }],
    ["a site unpublished since the lookup", "/", () => { site.published = false; }],
    ["an unpublished site whose home doc is published on its own", "/", () => { site.published = false; site.solo = [A]; }],
  ];

  it.each(scenarios)("%s", async (_name, at, arrange) => {
    const run = async (hint: string | null) => {
      arrange();
      site.hint = hint;
      await open([at]);
      const result = { path, shown, html: document.body.innerHTML.replace(/radix-[^"]*|:r\w+:|«\w+»/g, "") };
      observer?.disconnect();
      cleanup();
      document.body.innerHTML = "";
      return result;
    };
    const today = await run(null);
    const hinted = await run(A);
    expect(today.shown.length).toBeGreaterThan(1);
    expect(hinted).toEqual(today);
  });
});

describe("CustomDomainApp: finding the site", () => {
  it.each([500, "network"] as const)("doesn't call the domain unused when the lookup fails (%s)", async failure => {
    site.failing["site-by-host"] = failure;
    await open();
    expect(screen.getByRole("heading", { name: "Couldn’t load this page" })).toBeInTheDocument();
    expect(screen.queryByText(/no site is published/i)).toBeNull();
  });

  it("says so when no site uses the domain", async () => {
    site.failing["site-by-host"] = 404;
    await open();
    expect(screen.getByText(/no site is published/i)).toBeInTheDocument();
  });
});

describe("CustomDomainApp: after the landing", () => {
  it("replaces the root in history", async () => {
    await open(["/"]);
    await visit("/beta");
    await visit(-1);
    expect(path).toBe(`/${A}`);
    await visit(-1);
    // Nothing before it: the root entry was replaced, not kept.
    expect(path).toBe(`/${A}`);
  });

  it("asks the project again when returning to the root in-app", async () => {
    await open();
    await visit("/beta");
    site.home = B;
    requests = [];
    await visit("/");
    await waitFor(() => expect(path).toBe("/beta"));
    // The last one refreshes the nav, which still marks the old home doc.
    expect(requests).toEqual([PROJECT, page("beta"), PROJECT_BY_ID]);
    expect(screen.getByTestId("doc")).toHaveTextContent("beta body");
  });

  it("reaches the current home doc from the not-found page", async () => {
    await open(["/no/such/page"]);
    expect(screen.getByText(/no published document exists/i)).toBeInTheDocument();
    site.home = B;
    await visit("/");
    expect(path).toBe("/beta");
    expect(screen.getByTestId("doc")).toHaveTextContent("beta body");
  });

  it("loads the home doc again if the reader went Forward while it was loading", async () => {
    hold(doc(A));
    await open(["/", "/beta"], { at: 0 });
    hold(doc("beta"));
    await visit(1);
    const answerFirst = held.get(doc(A))!;
    hold(doc(A));
    await act(async () => { answerFirst(); });
    await settle();
    expect(path).toBe(`/${A}`);
    // Beta's late response lands under the home doc's URL; the refetch repairs it.
    await release(doc("beta"));
    await release(doc(A));
    await settle();
    expect(requests).toEqual([HOST, doc(A), doc("beta"), doc(A)]);
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
  });

  it("fetches the home doc again on every later visit", async () => {
    await open();
    await visit("/beta");
    requests = [];
    await visit(`/${A}`);
    expect(requests).toEqual([page(A)]);
  });
});
