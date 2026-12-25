import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import worker, { type Env } from "./index";

// Pages the worker fills in with a title and preview: share links, invites and
// custom domains. Their HTML names the current build's bundles, so it must
// always come from the current build, while the API is asked only once.

let build: string;
let apiCalls: string[];
let env: Env;

beforeEach(() => {
  build = "OLD";
  apiCalls = [];
  const store = new Map<string, Response>();
  vi.stubGlobal("caches", { default: {
    match: async (req: Request) => store.get(req.url)?.clone(),
    put: async (req: Request, res: Response) => { store.set(req.url, res); },
  } });
  const json = (data: unknown) => Response.json({ ok: true, data });
  env = {
    ASSETS: { fetch: async (req: Request) => {
      const { pathname } = new URL(req.url);
      // public/_headers marks everything under /assets/ as cacheable for a year.
      if (pathname !== "/") return new Response("not found", { status: 404, headers: { "Cache-Control": "public, max-age=31536000, immutable" } });
      if (req.headers.has("If-None-Match")) return new Response(null, { status: 304 });
      return new Response(req.method === "HEAD" ? null : `<html><head><title>Annex</title><script src="/assets/index-${build}.js"></script></head></html>`);
    } },
    API: { fetch: async (req: Request) => {
      const { pathname } = new URL(req.url);
      apiCalls.push(pathname);
      if (pathname.startsWith("/public/docs/")) {
        return json({ doc: { id: "d1", title: "Guide", content: "Hello." }, project: { id: "p1", name: "Site", vanity_slug: "site", custom_domain: null } });
      }
      if (pathname.startsWith("/invites/")) return json({ projectName: "Site", ownerName: "Sam", role: "editor" });
      if (pathname === "/public/site-by-host") return json({ projectId: "p1", homeDocId: "d1" });
      return new Response("{}", { status: 404 });
    } },
  } as unknown as Env;
});
afterEach(() => vi.unstubAllGlobals());

describe.each([
  ["a share link", "https://docs.cubityfir.st/s/site/d1", "Guide - Site"],
  ["an invite", "https://docs.cubityfir.st/invite/tok", "Site"],
  ["a custom domain", "https://docs.acme.com/d1", "Guide - Site"],
])("%s", (_name, url, title) => {
  const get = (init?: RequestInit) => worker.fetch(new Request(url, init), env);

  it("points at the new build right after a deploy, without asking the API again", async () => {
    const before = await (await get()).text();
    expect(before).toContain("index-OLD.js");
    expect(before).toMatch(new RegExp(`<title>[^<]*${title}[^<]*</title>`));
    const calls = apiCalls.length;

    build = "NEW";
    const after = await get();
    expect(await after.text()).toBe(before.replace("OLD", "NEW"));
    expect(after.headers.get("Cache-Control")).toBe("no-cache");
    expect(apiCalls).toHaveLength(calls);
  });

  it("isn't left blank by a link checker's HEAD, or a conditional request", async () => {
    await get({ method: "HEAD" });
    expect(await (await get({ headers: { "If-None-Match": '"x"' } })).text()).toContain(title);
    expect(await (await get()).text()).toContain(title);
  });
});

it("answers 404, not the page, for a bundle that no longer exists, and never lets it be kept", async () => {
  const res = await worker.fetch(new Request("https://docs.cubityfir.st/assets/index-GONE.js"), env);
  expect(res.status).toBe(404);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
});
