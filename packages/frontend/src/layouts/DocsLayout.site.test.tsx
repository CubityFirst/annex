import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate, useOutletContext, type NavigateFunction } from "react-router-dom";
import { DocsLayout, type DocsLayoutContext } from "./DocsLayout";

// Which role the pages inside the layout are told the user has.
let list: { id: string; name: string; role?: string }[];
let sites: Record<string, { name: string; role: string }>;
let siteRequests: string[];
let go: NavigateFunction;
let ctx: DocsLayoutContext;

function Page() {
  ctx = useOutletContext<DocsLayoutContext>();
  go = useNavigate();
  return <p>{`${ctx.projectName || "?"}: ${ctx.myRole ?? "no role"}`}</p>;
}
const open = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route element={<DocsLayout />}>
        <Route path="*" element={<Page />} />
      </Route>
    </Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  list = [{ id: "mine", name: "Mine", role: "owner" }];
  sites = {};
  siteRequests = [];
  window.localStorage.setItem("token", "jwt");
  vi.stubGlobal("fetch", async (input: string) => {
    const { pathname } = new URL(input, "http://localhost");
    const reply = (data: unknown, status = 200) => new Response(JSON.stringify({ ok: status < 400, data }), { status });
    if (pathname === "/api/projects") return reply(list);
    const id = pathname.match(/^\/api\/projects\/([^/]+)$/)?.[1];
    if (id) {
      siteRequests.push(id);
      return sites[id] ? reply({ id, ...sites[id] }) : reply(undefined, 500);
    }
    return /^\/api\/(docs|folders|files)$/.test(pathname) ? reply([]) : reply(undefined, 404);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("the site list", () => {
  it.each([[true, 500], [false, 200]])("tells the page whether it failed to load (%s)", async (failed, status) => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ ok: status < 400, data: [] }), { status }));
    open("/dashboard");
    await waitFor(() => expect(ctx.projectsFailed).toBe(failed));
  });

  it("loads by itself once the connection is back, and so do a site's pages", async () => {
    let down = true;
    const working = fetch;
    vi.stubGlobal("fetch", async (input: string) => {
      if (down) throw new TypeError("Failed to fetch");
      return input.startsWith("/api/docs?") ? new Response(JSON.stringify({ ok: true, data: [{ id: "d1", title: "Page", folder_id: null }] })) : working(input);
    });
    open("/projects/mine");
    await waitFor(() => expect([ctx.projectsFailed, ctx.docsFailed]).toEqual([true, true]));
    down = false;
    act(() => { window.dispatchEvent(new Event("online")); });
    await screen.findByText("Mine: owner");
    await waitFor(() => expect(ctx.docs.map(d => d.id)).toEqual(["d1"]));
    expect([ctx.projectsFailed, ctx.docsFailed]).toEqual([false, false]);
  });
});

describe("the open site's role", () => {
  it("comes from the site list when the site is in it, with no extra request", async () => {
    open("/projects/mine");
    await screen.findByText("Mine: owner");
    expect(siteRequests).toEqual([]);
  });

  it("is asked for when the user's access comes from an organization", async () => {
    sites.org1 = { name: "Org site", role: "editor" };
    open("/projects/org1");
    await screen.findByText("Org site: editor");
    expect(siteRequests).toEqual(["org1"]);
    expect(ctx.projects.map(p => p.id)).toEqual(["mine"]);
  });

  it("is asked for when the site was joined or created after the list loaded", async () => {
    open("/projects/mine");
    await screen.findByText("Mine: owner");
    sites.fresh = { name: "Fresh", role: "owner" };
    act(() => { void go("/projects/fresh"); });
    await screen.findByText("Fresh: owner");
    act(() => { void go("/projects/mine"); });
    await screen.findByText("Mine: owner");
  });

  it("is asked for when the list has the site without a role", async () => {
    list.push({ id: "new", name: "New" });
    sites.new = { name: "New", role: "owner" };
    open("/projects/new");
    await screen.findByText("New: owner");
  });

  it("is asked for again on the next page after a failed request", async () => {
    open("/projects/org1");
    await waitFor(() => expect(siteRequests).toEqual(["org1"]));
    screen.getByText("?: no role");
    sites.org1 = { name: "Org site", role: "admin" };
    act(() => { void go("/projects/org1/graph"); });
    await screen.findByText("Org site: admin");
  });
});
