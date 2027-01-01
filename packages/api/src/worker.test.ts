import { describe, it, expect, vi } from "vitest";
import worker, { type Env } from "./worker";

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;

function setup() {
  const limit = vi.fn(async (_opts: { key: string }) => ({ success: false }));
  const env = {
    SITE_ASSETS: { fetch: async () => new Response("<html>site</html>") },
    RATE_LIMITER_SIGNIN: { limit },
    APP_ORIGIN: "https://docs.cubityfir.st",
    OIDC_ISSUER: "https://auth.example.com",
  } as unknown as Env;
  const get = (url: string, headers?: Record<string, string>) =>
    worker.fetch(new Request(url, { headers, redirect: "manual" }), env, ctx);
  return { limit, get };
}

describe("the deployed worker", () => {
  it("serves the API under /api only", async () => {
    const { get } = setup();
    expect((await get("https://docs.cubityfir.st/api/v1/key")).status).toBe(401);
    // Without the prefix it is a page, on our host and on a customer's.
    for (const host of ["docs.cubityfir.st", "docs.acme.com"]) {
      const page = await get(`https://${host}/v1/key`);
      expect(await page.text()).toBe("<html>site</html>");
    }
  });

  it("answers the old frontend worker's service binding", async () => {
    const { get } = setup();
    expect((await get("https://api/v1/key")).status).toBe(401);
  });

  it("rate-limits sign-in by the real client IP, not one the client sent", async () => {
    const { get, limit } = setup();
    await get("https://docs.cubityfir.st/api/auth/login", { "CF-Connecting-IP": "203.0.113.9", "X-Client-IP": "198.51.100.1" });
    await get("https://docs.cubityfir.st/api/auth/login", { "X-Client-IP": "198.51.100.1" });
    expect(limit.mock.calls.map(([opts]) => opts.key)).toEqual(["signin-login:203.0.113.9", "signin-login:unknown"]);
  });

  it("sends old authorize links to the identity service", async () => {
    const { get } = setup();
    const res = await get("https://docs.cubityfir.st/oauth/authorize?a=1");
    expect(res.headers.get("Location")).toBe("https://auth.example.com/oauth/authorize?a=1");
  });
});
