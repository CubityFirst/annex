import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import * as Y from "yjs";
import { WysiwygEditor } from "./WysiwygEditor";

// The editor and CollabProvider together, against an in-memory room speaking
// the DocCollabRoom protocol. The page's own copy of the document (`value`)
// must never end up in the room next to, or instead of, the room's text.

vi.mock("@/lib/auth", () => ({ getToken: () => "token" }));

// Wire format: [0 sync, kind, length, bytes, edit number?], [2 epoch, length,
// bytes] and [3 saved, ...edit numbers].
// Everything here is short, so every length fits in one byte.
const framed = (head: number[], body: Uint8Array) => {
  if (body.length > 127) throw new Error("frame too long for this test");
  return new Uint8Array([...head, body.length, ...body]);
};
const STATE_VECTOR = 0, MISSING = 1, UPDATE = 2;

let room: Y.Doc;
let epoch: string | null;
let refuse: boolean;
// The room says when edits are stored; `unstored` are the numbers it owes.
let confirms: boolean;
let unstored: number[];
let sockets: FakeWebSocket[];

class FakeWebSocket extends EventTarget {
  static OPEN = 1;
  readyState = 0;
  binaryType = "";
  constructor(readonly url: string) {
    super();
    sockets.push(this);
    setTimeout(() => {
      if (refuse) return this.end(1006);
      this.readyState = 1;
      // The room speaks first, as soon as it accepts the connection.
      if (epoch !== null) this.receive(framed([2], new TextEncoder().encode(epoch)));
      if (confirms) this.receive(new Uint8Array([3]));
      this.receive(framed([0, STATE_VECTOR], Y.encodeStateVector(room)));
      this.dispatchEvent(new Event("open"));
    }, 5);
  }
  receive(frame: Uint8Array) {
    setTimeout(() => { if (this.readyState === 1) this.dispatchEvent(new MessageEvent("message", { data: frame.slice().buffer })); }, 1);
  }
  send([type, kind, length, ...body]: Uint8Array) {
    if (type !== 0) return;
    const payload = new Uint8Array(body.slice(0, length));
    expect(payload).toHaveLength(length);
    const ids = body.slice(length);
    if (!confirms) expect(ids).toEqual([]);
    unstored.push(...ids);
    if (kind === STATE_VECTOR) this.receive(framed([0, MISSING], Y.encodeStateAsUpdate(room, payload)));
    else Y.applyUpdate(room, payload, this);
  }
  end(code: number, reason = "") {
    this.readyState = 3;
    this.dispatchEvent(new CloseEvent("close", { code, reason }));
  }
  close() { this.readyState = 3; }
}

const roomText = () => room.getText("content").toString();
function newRoom(text: string, id: string) {
  room = new Y.Doc();
  room.getText("content").insert(0, text);
  epoch = id;
  room.on("update", (u: Uint8Array, origin: unknown) => {
    for (const s of sockets) if (s !== origin && s.readyState === 1) s.receive(framed([0, UPDATE], u));
  });
}

function open(value: string) {
  const onFatal = vi.fn();
  const onChange = vi.fn();
  const states: string[] = [];
  const { container, unmount } = render(
    <WysiwygEditor mode="raw" value={value} onChange={onChange} onCollabFatal={onFatal} onCollabSaveState={s => states.push(s)}
      collab={{ docId: "d1", user: { id: "u1", name: "U" }, session: "s1" }} />,
  );
  const view = EditorView.findFromDOM(container.querySelector(".cm-editor") as HTMLElement)!;
  return { view, onFatal, onChange, unmount, states, text: () => view.state.doc.toString() };
}
const run = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  sockets = [];
  refuse = false;
  confirms = false;
  unstored = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  newRoom("Shared text", "e1");
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("realtime editor", () => {
  it("shows the room's text, not a mix with the copy the page loaded", async () => {
    const e = open("Older copy of the text");
    await run(50);
    expect(e.text()).toBe("Shared text");
    expect(roomText()).toBe("Shared text");
    expect(sockets[0].url).toContain("session=s1");
  });

  it("keeps the document through dropped connections", async () => {
    const e = open("Shared text");
    await run(50);
    for (let i = 0; i < 3; i++) {
      sockets.at(-1)!.end(1006);
      await run(2000);
    }
    expect(sockets).toHaveLength(4);
    expect(roomText()).toBe("Shared text");
    expect(e.text()).toBe("Shared text");
  });

  it("sends what was typed while disconnected, and receives what others typed", async () => {
    const e = open("Shared text");
    await run(50);
    sockets[0].end(1006);
    e.view.dispatch({ changes: { from: 11, insert: "!" } });
    room.getText("content").insert(0, "> ");
    await run(2000);
    expect(roomText()).toBe("> Shared text!");
    expect(e.text()).toBe("> Shared text!");
  });

  it("carries over what was typed before the room answered", async () => {
    newRoom("New heading\nShared text", "e1");
    const e = open("Shared text");
    e.view.dispatch({ changes: { from: 11, insert: " typed" } });
    e.view.dispatch({ changes: { from: 0, insert: "Early " } });
    await run(50);
    expect(e.text()).toBe("New heading\nEarly Shared text typed");
    expect(roomText()).toBe(e.text());
  });

  it("puts edits in the right place in a document saved with Windows line endings", async () => {
    newRoom("a\nb\nc", "e1");
    const e = open("a\r\nb\r\nc");
    await run(50);
    e.view.dispatch({ changes: { from: 5, insert: "X" } });
    await run(50);
    expect(roomText()).toBe("a\nb\ncX");
    expect(e.text()).toBe("a\nb\ncX");
  });

  it("stops syncing, keeping the text, when the room was reset meanwhile", async () => {
    const e = open("Shared text");
    await run(50);
    sockets[0].end(1006);
    newRoom("Shared text", "e2");
    await run(2000);
    expect(roomText()).toBe("Shared text");
    expect(e.text()).toBe("Shared text");
    expect(e.onFatal).toHaveBeenCalledWith(expect.stringContaining("reset"));
  });

  it("stops rather than syncing with a server from before epochs", async () => {
    newRoom("", "e1");
    epoch = null;
    const e = open("Saved text");
    await run(50);
    expect(e.onFatal).toHaveBeenCalledTimes(1);
    expect(e.text()).toBe("Saved text");
    expect(roomText()).toBe("");
  });

  it("says so when it can't reconnect, instead of silently keeping edits to itself", async () => {
    const e = open("Shared text");
    await run(50);
    refuse = true;
    sockets[0].end(1006);
    await run(70_000);
    expect(e.onFatal).toHaveBeenCalledWith("Couldn't reach real-time sync.");
  });

  it("undo only takes back this editor's own typing", async () => {
    const e = open("Shared text");
    await run(50);
    room.getText("content").insert(0, "theirs ");
    await run(50);
    e.view.dispatch({ changes: { from: e.text().length, insert: " mine" } });
    await run(50);
    const undo = () => e.view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
    undo(); undo(); undo();
    await run(50);
    expect(roomText()).toBe("theirs Shared text");
  });
});

describe("whether the room has what was typed", () => {
  type Editor = ReturnType<typeof open>;
  const type = (e: Editor, insert: string) => e.view.dispatch({ changes: { from: 0, insert } });
  const store = () => { sockets.at(-1)!.receive(new Uint8Array([3, ...unstored.splice(0)])); return run(5); };

  beforeEach(() => { confirms = true; });

  it("is 'saving' until the room has stored it", async () => {
    const e = open("Shared text");
    await run(50);
    expect(e.states).toEqual([]); // opening a document, or others typing, is not an edit
    room.getText("content").insert(0, "theirs ");
    await run(50);
    expect(e.states).toEqual([]);
    type(e, "a");
    type(e, "b");
    expect(e.states).toEqual(["saving"]);
    await store();
    expect(e.states).toEqual(["saving", "saved"]);
  });

  it("is 'unsaved' while disconnected, and is sent and confirmed after that", async () => {
    const e = open("Shared text");
    await run(50);
    sockets[0].end(1006);
    expect(e.states).toEqual([]); // nothing typed, nothing to lose
    type(e, "offline ");
    expect(e.states).toEqual(["unsaved"]);
    await run(2000);
    expect(roomText()).toBe("offline Shared text");
    expect(e.states).toEqual(["unsaved", "saving"]);
    await store();
    expect(e.states.at(-1)).toBe("saved");
  });

  it("is 'unsaved' when the connection drops before the room confirmed it", async () => {
    const e = open("Shared text");
    await run(50);
    type(e, "x");
    sockets[0].end(1006);
    expect(e.states).toEqual(["saving", "unsaved"]);
    newRoom("Shared text", "e1");
    await run(2000);
    expect(roomText()).toContain("x");
  });

  it("is 'unsaved' on a connection that has gone quiet, however much is typed", async () => {
    const e = open("Shared text");
    await run(50);
    for (let i = 0; i < 8; i++) { type(e, "x"); await run(1000); }
    expect(e.states).toEqual(["saving", "unsaved"]);
    await store();
    expect(e.states.at(-1)).toBe("saved");
  });

  it("stays 'saving' through long typing that is confirmed along the way", async () => {
    const e = open("Shared text");
    await run(50);
    for (let i = 0; i < 10; i++) {
      type(e, "x");
      const sent = unstored.splice(0);
      type(e, "y");
      await run(2000);
      sockets.at(-1)!.receive(new Uint8Array([3, ...sent]));
      await run(5);
    }
    expect(e.states).toEqual(["saving"]);
  });

  it("is 'unsaved' for typing from before the first connection", async () => {
    refuse = true;
    const e = open("Shared text");
    type(e, "early ");
    await run(50);
    expect(e.states).toEqual(["unsaved"]);
    refuse = false;
    await run(2000);
    expect(roomText()).toBe("early Shared text");
    await store();
    expect(e.states.at(-1)).toBe("saved");
  });

  it("counts as saved once sent to a room that doesn't confirm", async () => {
    confirms = false;
    const e = open("Shared text");
    await run(50);
    type(e, "x");
    await run(60_000);
    expect(e.states).toEqual([]);
    sockets[0].end(1006);
    type(e, "y");
    await run(2000);
    expect(e.states).toEqual(["unsaved", "saved"]);
  });

  it("starts afresh when the editor closes", async () => {
    const e = open("Shared text");
    await run(50);
    sockets[0].end(1006);
    type(e, "x");
    e.unmount();
    expect(e.states).toEqual(["unsaved", "saved"]);
  });
});
