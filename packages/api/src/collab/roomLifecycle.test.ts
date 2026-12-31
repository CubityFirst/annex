import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { DocCollabRoom, type SavedOutside } from "./DocCollabRoom";

// The room's whole life - connect, edit, hibernate, crash, close, reopen -
// against a stand-in for the Durable Object runtime. What must never happen is
// that text someone typed or saved goes missing, or shows up twice.

const DOC_KEY = "p1/d1";
const DAY = 24 * 60 * 60 * 1000;

// Durable Object storage on the KV backend: values are copied and capped.
class FakeStorage {
  data = new Map<string, unknown>();
  alarmAt: number | null = null;
  private set(key: string, value: unknown) {
    if (value instanceof Uint8Array && value.buffer.byteLength > 128 * 1024) throw new Error(`value for ${key} exceeds 128 KiB`);
    this.data.set(key, structuredClone(value));
  }
  async get(key: string | string[]) {
    if (typeof key === "string") return structuredClone(this.data.get(key));
    return new Map(key.filter(k => this.data.has(k)).map(k => [k, structuredClone(this.data.get(k))]));
  }
  async put(key: string | Record<string, unknown>, value?: unknown) {
    if (typeof key === "string") return this.set(key, value);
    if (Object.keys(key).length > 128) throw new Error("too many keys");
    for (const [k, v] of Object.entries(key)) this.set(k, v);
  }
  async delete(key: string | string[]) {
    if (key.length > 128 && Array.isArray(key)) throw new Error("too many keys");
    for (const k of Array.isArray(key) ? key : [key]) this.data.delete(k);
  }
  async list({ prefix = "", limit = Infinity }: { prefix?: string; limit?: number } = {}) {
    const keys = [...this.data.keys()].filter(k => k.startsWith(prefix)).sort().slice(0, limit);
    return new Map(keys.map(k => [k, structuredClone(this.data.get(k))]));
  }
  async deleteAll() { this.data.clear(); }
  async setAlarm(at: number) { this.alarmAt = at; }
}

// The room's end of a connection; `peer` is the browser's.
class FakeSocket {
  readyState = 1;
  peer: Peer | null = null;
  closed: { code: number; reason: string } | null = null;
  private queue: Uint8Array[] = [];
  private attachment: unknown = null;
  accept() {}
  serializeAttachment(v: unknown) { this.attachment = structuredClone(v); }
  deserializeAttachment() { return structuredClone(this.attachment); }
  send(bytes: Uint8Array) { this.queue.push(bytes.slice()); }
  close(code: number, reason: string) { this.closed ??= { code, reason }; this.readyState = 3; }
  deliver(): boolean {
    const frames = this.queue.splice(0);
    for (const f of frames) this.peer?.receive(f);
    return frames.length > 0;
  }
}

let storage: FakeStorage;
let r2: Record<string, string>;
let r2Down: boolean;
let sockets: FakeSocket[];
let room: DocCollabRoom;

// A new instance on the same storage: what follows hibernation or a restart.
function wake() {
  const ctx = { storage, getWebSockets: () => sockets.filter(s => s.readyState === 1), acceptWebSocket: (s: FakeSocket) => sockets.push(s) };
  const env = {
    ASSETS: {
      get: async (k: string) => { if (r2Down) throw new Error("R2 down"); return k in r2 ? { text: async () => r2[k] } : null; },
      put: async (k: string, v: string) => { if (r2Down) throw new Error("R2 down"); r2[k] = v; },
    },
    // No revisions or sessions; membership lookups grant editor.
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ project_role: "editor", project_name: "n", org_role: null, org_name: null }) }) }) },
  };
  room = new DocCollabRoom(ctx as never, env as never);
  // Revision bookkeeping has its own tests; here only the text matters.
  (room as unknown as { checkpointRevision(): Promise<void> }).checkpointRevision = async () => {};
}
const crash = () => { for (const s of sockets) s.readyState = 3; sockets = []; wake(); };

class Peer {
  doc = new Y.Doc();
  socket!: FakeSocket;
  epoch: string | null = null;
  // The number to put on the next edits, and the room's confirmations so far.
  editId: number | null = null;
  saved: number[][] = [];
  constructor(readonly session: string) {
    this.doc.on("update", (u: Uint8Array, origin: unknown) => {
      if (origin === this || this.socket?.readyState !== 1) return;
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, 0);
      syncProtocol.writeUpdate(e, u);
      if (this.editId !== null) encoding.writeVarUint(e, this.editId++);
      this.outbox.push(encoding.toUint8Array(e));
    });
  }
  private outbox: Uint8Array[] = [];
  get text() { return this.doc.getText("content").toString(); }
  async connect() {
    const res = await room.fetch(upgrade(`&session=${this.session}`)) as unknown as { status: number; webSocket?: FakeSocket };
    if (res.status !== 101) return res.status;
    this.socket = sockets.at(-1)!;
    this.socket.peer = this;
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, 0);
    syncProtocol.writeSyncStep1(e, this.doc);
    this.outbox.push(encoding.toUint8Array(e));
    return res.status;
  }
  receive(frame: Uint8Array) {
    const d = decoding.createDecoder(frame);
    const type = decoding.readVarUint(d);
    if (type === 2) this.epoch = decoding.readVarString(d);
    if (type === 3) {
      const ids: number[] = [];
      while (decoding.hasContent(d)) ids.push(decoding.readVarUint(d));
      this.saved.push(ids);
    }
    if (type !== 0) return;
    const reply = encoding.createEncoder();
    encoding.writeVarUint(reply, 0);
    syncProtocol.readSyncMessage(d, reply, this.doc, this);
    if (encoding.length(reply) > 1) this.outbox.push(encoding.toUint8Array(reply));
  }
  async flush(): Promise<boolean> {
    const frames = this.outbox.splice(0);
    for (const f of frames) await room.webSocketMessage(this.socket as never, f.slice().buffer);
    return frames.length > 0;
  }
  type(at: number, text: string) { this.doc.getText("content").insert(at, text); }
  async leave() {
    this.socket.readyState = 3;
    await room.webSocketClose(this.socket as never, 1000, "", true);
  }
  // The connection dropped without the room or this tab doing anything.
  drop() { this.socket.readyState = 3; }
}

// Exchange messages until everyone is quiet.
async function settle(...peers: Peer[]) {
  for (let busy = true; busy;) {
    busy = false;
    for (const p of peers) {
      if (await p.flush()) busy = true;
      if (p.socket.deliver()) busy = true;
    }
  }
}
async function join(session: string): Promise<Peer> {
  const p = new Peer(session);
  expect(await p.connect()).toBe(101);
  await settle(p);
  return p;
}
const upgrade = (query: string) => new Request(`https://api/docs/d1/collab?token=t${query}`, {
  headers: { Upgrade: "websocket", "X-User-Id": "u1", "X-User-Name": "U", "X-Project-Id": "p1", "X-Doc-Id": "d1" },
});
// A save made somewhere else: the API writes R2, then tells the room.
async function saveOutside(saved: SavedOutside) {
  r2[DOC_KEY] = saved.content;
  await room.fetch(new Request("https://internal/", { method: "PUT", body: JSON.stringify(saved) }));
}
const flushed = () => vi.advanceTimersByTimeAsync(2_000);

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  storage = new FakeStorage();
  r2 = { [DOC_KEY]: "Hello world" };
  r2Down = false;
  sockets = [];
  vi.stubGlobal("WebSocketPair", class { 0 = {}; 1 = new FakeSocket(); });
  const RealResponse = Response;
  vi.stubGlobal("Response", class {
    constructor(body: BodyInit | null, init: ResponseInit & { webSocket?: unknown } = {}) {
      if (init.status === 101) return { status: 101, webSocket: init.webSocket } as never;
      return new RealResponse(body, init) as never;
    }
  });
  wake();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("opening a document", () => {
  it("gives everyone the saved text once, even when they connect at the same moment", async () => {
    const a = new Peer("a"), b = new Peer("b");
    await Promise.all([a.connect(), b.connect()]);
    // connect() reads the newest socket, so pair them up explicitly.
    [a.socket, b.socket] = sockets;
    a.socket.peer = a; b.socket.peer = b;
    await settle(a, b);
    expect([a.text, b.text]).toEqual(["Hello world", "Hello world"]);
  });

  it("uses \\n line endings, so editor offsets match, whatever the file came with", async () => {
    r2[DOC_KEY] = "a\r\nb\rc";
    const a = await join("a");
    expect(a.text).toBe("a\nb\nc");
    a.type(5, "!");
    await settle(a);
    await a.leave();
    expect(r2[DOC_KEY]).toBe("a\nb\nc!");
  });

  it("asks clients to retry, and saves nothing, when the document can't be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    r2Down = true;
    expect(await new Peer("a").connect()).toBe(503);
    r2Down = false;
    expect((await join("a")).text).toBe("Hello world");
  });

  it("turns away tabs from before editor sessions, which would wipe the text on reconnect", async () => {
    const closed = vi.spyOn(FakeSocket.prototype, "close");
    await room.fetch(upgrade(""));
    expect(closed).toHaveBeenCalledWith(1008, expect.stringContaining("reload"));
    expect(sockets).toHaveLength(0);
    // Browsers reject close reasons over 123 bytes.
    expect(new TextEncoder().encode(closed.mock.calls[0][1]).length).toBeLessThanOrEqual(123);
  });
});

describe("edits survive", () => {
  it("a dropped connection, including what was typed while offline", async () => {
    const a = await join("a"), b = await join("b");
    a.drop();
    a.type(0, "[offline] ");
    b.type(11, "!");
    await settle(b);
    await a.connect();
    await settle(a, b);
    expect(a.text).toBe("[offline] Hello world!");
    expect(b.text).toBe(a.text);
  });

  it("hibernation before the 30-second save", async () => {
    const a = await join("a");
    a.type(11, " and more");
    await settle(a);
    await flushed();
    wake(); // same sockets, memory gone
    await room.alarm();
    expect(r2[DOC_KEY]).toBe("Hello world and more");
    a.type(0, "> ");
    await settle(a);
    await a.leave();
    expect(r2[DOC_KEY]).toBe("> Hello world and more");
  });

  it("a restart before anything was stored", async () => {
    const a = await join("a");
    a.type(11, "!!");
    await settle(a);
    crash();
    await a.connect();
    await settle(a);
    expect(a.text).toBe("Hello world!!");
    await a.leave();
    expect(r2[DOC_KEY]).toBe("Hello world!!");
  });

  it("a document far over the 128 KiB limit of one stored value", async () => {
    const a = await join("a");
    for (let i = 0; i < 6; i++) { a.type(0, `${i}`.repeat(60_000)); await settle(a); }
    await flushed();
    const expected = a.text;
    crash();
    expect((await join("b")).text).toBe(expected);
    await a.connect();
    await settle(a);
    await a.leave();
    await sockets.at(0)!.peer!.leave();
    expect(r2[DOC_KEY]).toBe(expected);
    crash();
    expect((await join("c")).text).toBe(expected);
  });

  it("R2 being down when the last person leaves", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const a = await join("a");
    a.type(11, " saved later");
    await settle(a);
    r2Down = true;
    await a.leave();
    r2Down = false;
    wake();
    await room.alarm();
    expect(r2[DOC_KEY]).toBe("Hello world saved later");
  });

  it("deleting everything stays deleted", async () => {
    const a = await join("a");
    a.doc.getText("content").delete(0, 11);
    await settle(a);
    await a.leave();
    expect(r2[DOC_KEY]).toBe("");
    crash();
    expect((await join("b")).text).toBe("");
  });

  it("nonstop typing, without the log growing forever", async () => {
    const a = await join("a");
    for (let i = 0; i < 200; i++) { a.type(0, "x"); await settle(a); await flushed(); }
    expect([...storage.data.keys()].filter(k => k.startsWith("log:")).length).toBeLessThanOrEqual(65);
    crash();
    expect((await join("b")).text).toBe("x".repeat(200) + "Hello world");
  });
});

describe("confirming edits", () => {
  const stored = () => [...storage.data.keys()].some(k => k.startsWith("log:"));

  it("says on connecting that it does, and confirms only what is stored", async () => {
    const a = await join("a"), b = await join("b");
    expect(a.saved).toEqual([[]]);
    a.editId = 200; // two bytes on the wire
    a.type(0, "x");
    a.type(0, "y");
    await settle(a, b);
    expect(stored()).toBe(false);
    expect(a.saved).toEqual([[]]);
    await flushed();
    await settle(a, b);
    expect(stored()).toBe(true);
    expect(a.saved).toEqual([[], [200, 201]]);
    expect(b.saved).toEqual([[]]);
    expect(b.text).toBe("yxHello world");
  });

  it("stores more in one go than a single put() takes", async () => {
    const a = await join("a");
    const text = a.doc.getText("content");
    // Deleted text leaves the document, but not the updates waiting to be stored.
    for (let i = 0; i < 35; i++) { a.type(0, "x".repeat(400_000)); text.delete(0, 400_000); }
    a.editId = 1;
    a.type(0, "Final ");
    await settle(a);
    const put = vi.spyOn(storage, "put");
    await flushed();
    await settle(a);
    const written = put.mock.calls.flatMap(([entry]) => Object.keys(entry)).filter(k => k.startsWith("log:"));
    expect(written.length).toBeGreaterThan(128);
    expect(a.saved).toEqual([[], [1]]);
    crash();
    expect((await join("b")).text).toBe("Final Hello world");
  });

  it("stays silent when storing fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const a = await join("a");
    vi.spyOn(storage, "put").mockRejectedValue(new Error("storage down"));
    a.editId = 1;
    a.type(0, "x");
    await settle(a);
    await flushed();
    await settle(a);
    expect(a.saved).toEqual([[]]);
  });

  it("confirms an edit it already had from someone else", async () => {
    const a = await join("a");
    a.editId = 1;
    a.type(0, "x");
    await settle(a);
    const again = encoding.createEncoder();
    encoding.writeVarUint(again, 0);
    syncProtocol.writeUpdate(again, Y.encodeStateAsUpdate(a.doc));
    encoding.writeVarUint(again, 2);
    await room.webSocketMessage(a.socket as never, encoding.toUint8Array(again).slice().buffer);
    await flushed();
    await settle(a);
    expect(a.saved).toEqual([[], [1, 2]]);
  });
});

describe("saves made outside the room", () => {
  it("are what the next session starts from", async () => {
    const a = await join("a");
    a.type(11, " v2");
    await settle(a);
    await a.leave();
    await saveOutside({ content: "Hello world", base: null });
    const b = await join("b");
    expect(b.text).toBe("Hello world");
    await b.leave();
    expect(r2[DOC_KEY]).toBe("Hello world");
  });

  it("are picked up on opening even if the room was never told", async () => {
    await (await join("a")).leave();
    r2[DOC_KEY] = "changed elsewhere";
    wake();
    expect((await join("b")).text).toBe("changed elsewhere");
  });

  it("replace the text of an open session when a version is restored", async () => {
    const a = await join("a");
    a.type(11, " unsaved");
    await settle(a);
    await saveOutside({ content: "Restored", base: null });
    await settle(a);
    expect(a.text).toBe("Restored");
    expect(r2[DOC_KEY]).toBe("Restored");
  });

  it("are merged with edits elsewhere in an open document", async () => {
    const a = await join("a");
    a.type(11, " typing");
    await settle(a);
    await saveOutside({ content: "cover\nHello world", base: "Hello world" });
    await settle(a);
    expect(a.text).toBe("cover\nHello world typing");
    expect(r2[DOC_KEY]).toBe("cover\nHello world typing");
  });

  it("don't undo a colleague's newer typing when they come from a connected editor", async () => {
    const a = await join("a"), b = await join("b");
    a.type(11, " A");
    await settle(a, b);
    const draft = a.text;
    b.type(0, "B ");
    await settle(a, b);
    await saveOutside({ content: draft, base: "Hello world", editorSession: "a" });
    await settle(a, b);
    expect(b.text).toBe("B Hello world A");
    expect(r2[DOC_KEY]).toBe("B Hello world A");
  });

  it("don't create a room for a document nobody edits live", async () => {
    await saveOutside({ content: "x", base: "Hello world" });
    expect(storage.data.size).toBe(0);
  });
});

describe("identity and clean-up", () => {
  it("keeps one epoch across reconnects and restarts, and starts a new one after a reset", async () => {
    const a = await join("a");
    const first = a.epoch;
    expect(first).toBeTruthy();
    crash();
    expect((await join("b")).epoch).toBe(first);
    await room.fetch(new Request("https://internal/", { method: "DELETE" }));
    sockets = [];
    expect((await join("c")).epoch).not.toBe(first);
  });

  it("a reset room stays gone when its closing sockets report in", async () => {
    const a = await join("a");
    await room.fetch(new Request("https://internal/", { method: "DELETE" }));
    await room.webSocketClose(a.socket as never, 1001, "", true);
    expect(storage.data.size).toBe(0);
  });

  it("evicts a room a week after everyone left, but never one in use", async () => {
    const a = await join("a");
    vi.setSystemTime(Date.now() + 8 * DAY);
    wake();
    await room.alarm();
    a.type(11, "!");
    await settle(a);
    expect(a.text).toBe("Hello world!");
    await a.leave();
    vi.setSystemTime(Date.now() + 7 * DAY);
    wake();
    await room.alarm();
    expect(storage.data.size).toBe(0);
    expect(r2[DOC_KEY]).toBe("Hello world!");
  });

  it("opens rooms stored by the previous version", async () => {
    const old = new Y.Doc();
    old.getText("content").insert(0, "Hello world");
    storage.data.set("ydoc", Y.encodeStateAsUpdate(old));
    storage.data.set("docKey", DOC_KEY);
    const a = await join("a");
    expect(a.text).toBe("Hello world");
    await a.leave();
    expect(storage.data.has("ydoc")).toBe(false);
  });
});
