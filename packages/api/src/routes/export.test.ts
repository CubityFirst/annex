import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { unzipSync } from "fflate";
import { handleProjectExport } from "./export";
import { routeCaller } from "../test/routeCaller";

vi.mock("../lib/access", () => ({ resolveRole: vi.fn() }));

import { resolveRole } from "../lib/access";

const user = { userId: "user-1", email: "a@example.com" } as unknown as Parameters<typeof handleProjectExport>[2];

function makeEnv() {
  const firsts: unknown[] = [];
  const alls: unknown[] = [];
  const first = vi.fn(() => Promise.resolve(firsts.shift() ?? null));
  const all = vi.fn(() => Promise.resolve(alls.shift() ?? { results: [] }));
  const bind = vi.fn(() => ({ first, all }));
  const prepare = vi.fn(() => ({ bind }));
  const get = vi.fn(async () => null); // R2 objects absent → empty zip entries
  return {
    env: { DB: { prepare }, ASSETS: { get } } as unknown as Parameters<typeof handleProjectExport>[1],
    get,
    queueFirst: (v: unknown) => firsts.push(v),
    queueAll: (v: unknown) => alls.push(v),
  };
}

const call = routeCaller(handleProjectExport, user);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(resolveRole).mockResolvedValue("admin");
});

describe("handleProjectExport", () => {
  it("404s for a non-GET method", async () => {
    // Queue a full happy-path dataset so the 404 pins the method guard, not a
    // missing project row: deleting the `method !== "GET"` check would otherwise
    // reach the zip path and 200.
    const { env, queueFirst, queueAll } = makeEnv();
    queueFirst({ name: "My Project" });
    queueAll({ results: [{ id: "d1", title: "Doc One", folder_id: null }] });
    queueAll({ results: [] });
    queueAll({ results: [] });
    const res = await call(env, "POST", "/projects/p1/export");
    expect(res.status).toBe(404);
  });

  it("404s when the caller isn't a member", async () => {
    vi.mocked(resolveRole).mockResolvedValue(null);
    // Queue a full happy-path dataset so the 404 pins the `role === null` gate:
    // without it the handler would reach the zip path and 200.
    const { env, queueFirst, queueAll } = makeEnv();
    queueFirst({ name: "My Project" });
    queueAll({ results: [{ id: "d1", title: "Doc One", folder_id: null }] });
    queueAll({ results: [] });
    queueAll({ results: [] });
    const res = await call(env, "GET", "/projects/p1/export");
    expect(res.status).toBe(404);
  });

  it("403s for a member below admin", async () => {
    vi.mocked(resolveRole).mockResolvedValue("editor");
    const { env } = makeEnv();
    const res = await call(env, "GET", "/projects/p1/export");
    expect(res.status).toBe(403);
  });

  it("404s when the project row is missing", async () => {
    const { env } = makeEnv(); // projectRow first() → null
    const res = await call(env, "GET", "/projects/p1/export");
    expect(res.status).toBe(404);
  });

  it("streams a zip (200) with the right headers for an admin", async () => {
    const { env, queueFirst, queueAll } = makeEnv();
    queueFirst({ name: "My Project" }); // projectRow
    queueAll({ results: [
      { id: "d1", title: "Doc One", folder_id: "fd1" },
      { id: "d2", title: "Doc Two", folder_id: "fd2" },
    ] }); // docs
    queueAll({ results: [{ id: "x1", name: "pic.png", folder_id: "ff1" }] }); // files
    queueAll({ results: [
      { id: "fd1", name: "Docs Folder", parent_id: null, type: "docs" },
      { id: "fd2", name: "Q1/Q2", parent_id: "fd1", type: "docs" },
      { id: "ff1", name: "Files Folder", parent_id: null, type: "files" },
    ] }); // folders
    const res = await call(env, "GET", "/projects/p1/export");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/zip");
    expect(res.headers.get("Content-Disposition")).toContain('filename="My Project.zip"');
    // Drain the stream and parse the zip: assert the exact set of entry paths,
    // each placed under its folder (doc -> ".md", file -> raw name), with a
    // "/" in a folder name replaced so it can't add a level.
    const buf = await res.arrayBuffer();
    const entries = unzipSync(new Uint8Array(buf));
    expect(Object.keys(entries).sort()).toEqual([
      "Docs Folder/Doc One.md",
      "Docs Folder/Q1_Q2/Doc Two.md",
      "Files Folder/pic.png",
    ]);
  });

  it("streams an empty zip when the project has no docs/files", async () => {
    const { env, queueFirst } = makeEnv();
    queueFirst({ name: "Empty" });
    // docs/files/folders default to { results: [] }
    const res = await call(env, "GET", "/projects/p1/export");
    expect(res.status).toBe(200);
    const buf = await res.arrayBuffer();
    const entries = unzipSync(new Uint8Array(buf));
    expect(Object.keys(entries)).toHaveLength(0);
  });
});

describe("handleProjectExport backpressure", () => {
  const MB = 1024 * 1024;
  const CHUNK = 256 * 1024;

  // An R2 whose bodies are produced only when pulled, so `pulled` is exactly
  // how much the export has read so far.
  function makeSite(opts: { files: number; chunks: number; chunkSize?: number; failAfter?: number }) {
    const { env, get, queueFirst, queueAll } = makeEnv();
    const stats = { pulled: 0, cancelled: 0 };
    const size = opts.chunkSize ?? CHUNK;
    get.mockImplementation((async (key: string) => {
      let sent = 0;
      const fill = Number(key.replace(/\D/g, "")) + 1;
      const body = new ReadableStream<Uint8Array>({
        pull(c) {
          if (sent === opts.failAfter) return c.error(new Error("R2 failed"));
          if (sent === opts.chunks) return c.close();
          sent++;
          stats.pulled += size;
          c.enqueue(new Uint8Array(size).fill(fill));
        },
        cancel() { stats.cancelled++; },
      }, { highWaterMark: 0 });
      return { size: opts.chunks * size, body, arrayBuffer: () => new Response(body).arrayBuffer() };
    }) as unknown as () => Promise<null>);
    queueFirst({ name: "Big" });
    queueAll({ results: [] });
    queueAll({ results: Array.from({ length: opts.files }, (_, i) => ({ id: `f${i}`, name: `f${i}.bin`, folder_id: null, size: opts.chunks * size })) });
    return { env, get, stats, total: opts.files * opts.chunks * size };
  }

  // Long enough for an unthrottled pump to read everything.
  async function settle() {
    for (let i = 0; i < 50; i++) await new Promise(r => setTimeout(r, 0));
  }

  const unhandled: unknown[] = [];
  const onUnhandled = (err: unknown) => { unhandled.push(err); };
  beforeEach(() => {
    unhandled.length = 0;
    process.on("unhandledRejection", onUnhandled);
  });
  afterEach(() => { process.off("unhandledRejection", onUnhandled); });

  it("stops reading R2 while nobody reads, then delivers the whole zip", async () => {
    const { env, stats, total } = makeSite({ files: 4, chunks: 20 }); // 20 MB
    const res = await call(env, "GET", "/projects/p1/export");
    await settle();
    expect(stats.pulled).toBeGreaterThan(0);
    expect(stats.pulled).toBeLessThanOrEqual(5 * MB);

    const entries = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(stats.pulled).toBe(total);
    expect(Object.keys(entries)).toEqual(["f0.bin", "f1.bin", "f2.bin", "f3.bin"]);
    Object.values(entries).forEach((data, i) => {
      expect(data.length).toBe(20 * CHUNK);
      expect(data.every(b => b === i + 1)).toBe(true);
    });
    expect(unhandled).toEqual([]);
  });

  it("reads a small export ahead of the client", async () => {
    // Fits the buffer: R2 reads overlap the download instead of waiting for it.
    const { env, get, stats, total } = makeSite({ files: 20, chunks: 1, chunkSize: 1024 });
    const res = await call(env, "GET", "/projects/p1/export");
    await settle();
    expect(get).toHaveBeenCalledTimes(20);
    expect(stats.pulled).toBe(total);
    expect(Object.keys(unzipSync(new Uint8Array(await res.arrayBuffer())))).toHaveLength(20);
  });

  it("reads small objects six at a time, and no further ahead while nobody reads", async () => {
    const { env, get, stats, total } = makeSite({ files: 60, chunks: 1 }); // 15 MB of 256 KB files
    const read = get.getMockImplementation()!;
    let open = 0;
    let most = 0;
    get.mockImplementation((async (...args: []) => {
      most = Math.max(most, ++open);
      await new Promise(r => setTimeout(r, 0));
      open--;
      return read(...args);
    }) as unknown as () => Promise<null>);
    const res = await call(env, "GET", "/projects/p1/export");
    await settle();
    expect(most).toBe(6);
    expect(stats.pulled).toBeLessThanOrEqual(6 * MB); // the 4 MB buffer and what was read ahead
    const entries = Object.entries(unzipSync(new Uint8Array(await res.arrayBuffer())));
    expect(stats.pulled).toBe(total);
    expect(entries.map(([name]) => name)).toEqual(Array.from({ length: 60 }, (_, i) => `f${i}.bin`));
    entries.forEach(([, data], i) => expect(data[0]).toBe(i + 1));
  });

  it("streams a doc that turns out to be big instead of reading it ahead", async () => {
    const { env, get, queueFirst, queueAll } = makeEnv();
    const big = new Uint8Array(MB).fill(7);
    const arrayBuffer = vi.fn();
    get.mockImplementation((async () => ({ size: big.length, body: new Blob([big]).stream(), arrayBuffer })) as unknown as () => Promise<null>);
    queueFirst({ name: "S" });
    queueAll({ results: [{ id: "d1", title: "Big", folder_id: null }] });
    const res = await call(env, "GET", "/projects/p1/export");
    expect(unzipSync(new Uint8Array(await res.arrayBuffer()))["Big.md"]).toEqual(big);
    expect(arrayBuffer).not.toHaveBeenCalled();
  });

  it("stops reading R2 when the client disconnects", async () => {
    const { env, get, stats, total } = makeSite({ files: 4, chunks: 20 });
    const res = await call(env, "GET", "/projects/p1/export");
    const reader = res.body!.getReader();
    await reader.read();
    await reader.cancel();
    await settle();
    const after = stats.pulled;
    expect(after).toBeLessThan(total / 2);
    expect(stats.cancelled).toBe(1);
    await settle();
    expect(stats.pulled).toBe(after);
    expect(get).toHaveBeenCalledTimes(1);
    expect(unhandled).toEqual([]);
  });

  it("stops when the client disconnects while the buffer is full", async () => {
    const { env, get, stats } = makeSite({ files: 4, chunks: 20 });
    const res = await call(env, "GET", "/projects/p1/export");
    await settle();
    const before = stats.pulled;
    await res.body!.cancel();
    await settle();
    expect(stats.pulled).toBe(before);
    expect(stats.cancelled).toBe(1);
    expect(get).toHaveBeenCalledTimes(1);
    expect(unhandled).toEqual([]);
  });

  it("errors the download when the zip library reports an error", async () => {
    // 400 nested 200-character folders exceed the zip format's path limit.
    const { env, queueFirst, queueAll } = makeEnv();
    queueFirst({ name: "Deep" });
    queueAll({ results: [{ id: "d1", title: "Doc", folder_id: "f399" }] });
    queueAll({ results: [] });
    queueAll({ results: Array.from({ length: 400 }, (_, i) => ({
      id: `f${i}`, name: "x".repeat(200), parent_id: i ? `f${i - 1}` : null, type: "docs",
    })) });
    const res = await call(env, "GET", "/projects/p1/export");
    await expect(res.arrayBuffer()).rejects.toThrow("filename too long");
    await settle();
    expect(unhandled).toEqual([]);
  });

  it("errors the download when an R2 object fails partway", async () => {
    const { env, get } = makeSite({ files: 2, chunks: 20, failAfter: 2 });
    const res = await call(env, "GET", "/projects/p1/export");
    expect(res.status).toBe(200);
    await expect(res.arrayBuffer()).rejects.toThrow("R2 failed");
    await settle();
    expect(get).toHaveBeenCalledTimes(1);
    expect(unhandled).toEqual([]);
  });
});
