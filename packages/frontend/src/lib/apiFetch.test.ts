// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { apiFetchJson } from "./apiFetch";
import { getToken, setToken } from "./auth";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("apiFetchJson", () => {
  it("resolves with status 0 when the request never reaches the server", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(apiFetchJson("/api/x")).resolves.toEqual({
      ok: false,
      status: 0,
      error: "Could not connect to the server.",
    });
  });

  it.each([
    ["no reply", () => new Promise<Response>(() => {})],
    ["a reply that stops midway", async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"ok":')); } }))],
  ])("gives up after timeoutMs on %s", async (_name, reply) => {
    fetchMock.mockImplementation((_url: string, { signal }: RequestInit) => {
      const cut = new Promise<never>((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason)));
      return Promise.race([cut, reply()]).then(res => {
        const read = res.json.bind(res);
        res.json = () => Promise.race([cut, read()]);
        return res;
      });
    });
    await expect(apiFetchJson("/api/x", { timeoutMs: 20 })).resolves.toEqual({
      ok: false, status: 0, error: "Could not connect to the server.",
    });
  });

  it("still rejects when the request was aborted", async () => {
    fetchMock.mockRejectedValue(new DOMException("Aborted", "AbortError"));
    await expect(apiFetchJson("/api/x")).rejects.toMatchObject({ name: "AbortError" });
  });

  it("still rejects with the caller's own abort reason", async () => {
    const ctrl = new AbortController();
    const reason = new Error("left the page");
    ctrl.abort(reason);
    fetchMock.mockRejectedValue(reason);
    await expect(apiFetchJson("/api/x", { signal: ctrl.signal })).rejects.toBe(reason);
  });

  it("keeps the real status when the reply is cut off midway", async () => {
    fetchMock.mockResolvedValue(new Response('{"ok":true,"da', { status: 200 }));
    await expect(apiFetchJson("/api/x")).resolves.toEqual({ ok: false, status: 200 });
  });

  it("passes a server error through unchanged", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: false, error: "boom" }), { status: 500 }));
    await expect(apiFetchJson("/api/x")).resolves.toEqual({ ok: false, status: 500, error: "boom" });
  });
});

describe("an expired session", () => {
  const replace = vi.fn();
  const at = (pathname: string, search = "") => vi.stubGlobal("location", { pathname, search, replace });

  beforeEach(() => {
    replace.mockReset();
    setToken("a-token");
    fetchMock.mockResolvedValue(new Response(null, { status: 401 }));
  });
  afterEach(() => localStorage.clear());

  it("signs out and remembers the page to come back to", async () => {
    at("/projects/p1/docs/d1", "?view=raw");
    await expect(apiFetchJson("/api/x")).resolves.toEqual({ ok: false, status: 401, redirected: true });
    expect(replace.mock.calls).toEqual([["/login?reason=expired&next=%2Fprojects%2Fp1%2Fdocs%2Fd1%3Fview%3Draw"]]);
    expect(getToken()).toBeNull();
  });

  // The reply to a request the previous page sent before it moved to sign-in.
  it.each(["/login", "/register"])("leaves a sign-in under way on %s alone", async path => {
    at(path);
    await expect(apiFetchJson("/api/x")).resolves.toEqual({ ok: false, status: 401, redirected: true });
    expect(replace).not.toHaveBeenCalled();
    expect(getToken()).toBe("a-token");
  });
});
