import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { apiFetchJson } from "./apiFetch";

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
