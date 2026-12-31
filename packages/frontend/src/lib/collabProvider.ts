import * as Y from "yjs";
import { Awareness, encodeAwarenessUpdate, applyAwarenessUpdate } from "y-protocols/awareness";
import { getToken } from "./auth";

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
// The room's identity, sent first on every connection (see DocCollabRoom).
const MSG_EPOCH = 2;
// The numbers of our edits that the room has stored.
const MSG_SAVED = 3;

// The room stores edits in batches, about 2 seconds after they arrive. With no
// word for this long, the connection is probably dead (a browser can take
// minutes to notice), so the edits may never have arrived.
const CONFIRM_TIMEOUT_MS = 6_000;

// Where this editor's own typing is:
//   saved    the room has stored it
//   saving   on its way: sent a moment ago, not confirmed yet
//   unsaved  only in this tab, as far as we know
export type CollabSaveState = "saved" | "saving" | "unsaved";

function encodeVarUint(n: number): number[] {
  const out: number[] = [];
  while (n > 0x7f) { out.push((n & 0x7f) | 0x80); n >>>= 7; }
  out.push(n & 0x7f);
  return out;
}

function readVarUint(buf: Uint8Array, offset: number): [number, number] {
  let num = 0, shift = 0;
  while (true) {
    const b = buf[offset++];
    num |= (b & 0x7f) << shift;
    shift += 7;
    if ((b & 0x80) === 0) break;
  }
  return [num, offset];
}

export interface CollabProviderOptions {
  // Identifies this editor to the room. A save that carries the same id (the
  // `editorSession` field of PUT /docs/:id) is known to be in the room already.
  session: string;
  // Fires once, when the Y.Doc first holds the room's document. Until then the
  // Y.Doc is empty and must not be written to: the room owns the text, and
  // anything inserted before the first sync would be duplicated by it.
  onSynced?: () => void;
  // Terminal signal - syncing can't continue (doc size cap exceeded, access lost, the room
  // was reset, or it stayed unreachable). The provider stops trying after this fires.
  onFatal?: (reason: string) => void;
  // `saveState` may have changed.
  onSaveState?: () => void;
}

export class CollabProvider {
  private ws: WebSocket | null = null;
  private destroyed = false;
  private disposed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay = 1000;
  private failuresWithoutOpen = 0;
  private currentAttemptOpened = false;
  private lastCloseCode = 0;
  private lastCloseReason = "";
  private epoch: string | null = null;
  // This connection has exchanged state with the room. Edits made before that
  // are part of the exchange, so they aren't sent on their own.
  private exchanged = false;
  private synced = false;
  // Whether the room on this connection says when edits are stored. Rooms from
  // before MSG_SAVED don't; there, an edit counts as saved once it is sent.
  private confirms = false;
  // Edits that are not on their way to the room, and the numbers of those that are.
  private unsent = false;
  private unconfirmed = new Set<number>();
  private lastEditId = 0;
  private overdue = false;
  private confirmTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly ydoc: Y.Doc,
    private readonly awareness: Awareness,
    private readonly docId: string,
    private readonly options: CollabProviderOptions,
  ) {
    this.ydoc.on("update", this.onDocUpdate);
    this.awareness.on("update", this.onAwarenessUpdate);
    this.connect();
  }

  get saveState(): CollabSaveState {
    if (this.unsent || this.overdue) return "unsaved";
    return this.unconfirmed.size > 0 ? "saving" : "saved";
  }

  private connect() {
    if (this.destroyed) return;
    // Re-read the token on each attempt so that a refreshed login or revoked
    // session doesn't leave us pounding the server with a stale token forever.
    const token = getToken();
    if (!token) {
      this.fail("You're signed out.");
      return;
    }
    this.currentAttemptOpened = false;
    this.confirms = false;
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/api/docs/${this.docId}/collab?token=${encodeURIComponent(token)}&session=${encodeURIComponent(this.options.session)}`);
    ws.binaryType = "arraybuffer";
    ws.addEventListener("open", this.onOpen);
    ws.addEventListener("message", this.onMessage);
    const onDisconnect = (ev: Event) => {
      ws.removeEventListener("close", onDisconnect);
      ws.removeEventListener("error", onDisconnect);
      // CloseEvent carries the server's close code/reason; an `error` event has neither.
      // The error case will be followed by a close event in normal browser behavior, but
      // if we somehow only get error we want to still reconnect, so default to 0.
      if (ev instanceof CloseEvent) {
        this.lastCloseCode = ev.code;
        this.lastCloseReason = ev.reason;
      } else {
        this.lastCloseCode = 0;
        this.lastCloseReason = "";
      }
      this.onClose();
    };
    ws.addEventListener("close", onDisconnect);
    ws.addEventListener("error", onDisconnect);
    this.ws = ws;
  }

  private send(type: number, payload: Uint8Array) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const typeBytes = encodeVarUint(type);
    const lenBytes = encodeVarUint(payload.length);
    const msg = new Uint8Array(typeBytes.length + lenBytes.length + payload.length);
    msg.set(typeBytes, 0);
    msg.set(lenBytes, typeBytes.length);
    msg.set(payload, typeBytes.length + lenBytes.length);
    this.ws.send(msg);
  }

  // Sends an edit of ours, numbered so that the room can confirm it.
  private sendEdit(syncType: number, update: Uint8Array) {
    if (!this.confirms) {
      this.sendSyncPayload(syncType, update);
      return;
    }
    const id = ++this.lastEditId;
    this.sendSyncPayload(syncType, update, id);
    this.unconfirmed.add(id);
    if (this.confirmTimer === null) this.awaitConfirmation();
  }

  // (Re)starts the wait for the room's next confirmation.
  private awaitConfirmation() {
    if (this.confirmTimer !== null) clearTimeout(this.confirmTimer);
    this.confirmTimer = null;
    this.overdue = false;
    if (this.unconfirmed.size === 0) return;
    this.confirmTimer = setTimeout(() => {
      this.overdue = true;
      this.options.onSaveState?.();
    }, CONFIRM_TIMEOUT_MS);
  }

  private sendSyncPayload(syncType: number, payload: Uint8Array, editId?: number) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const typeBytes = encodeVarUint(MSG_SYNC);
    const syncTypeBytes = encodeVarUint(syncType);
    const lenBytes = encodeVarUint(payload.length);
    const idBytes = editId === undefined ? [] : encodeVarUint(editId);
    const msg = new Uint8Array(typeBytes.length + syncTypeBytes.length + lenBytes.length + payload.length + idBytes.length);
    msg.set(typeBytes, 0);
    msg.set(syncTypeBytes, typeBytes.length);
    msg.set(lenBytes, typeBytes.length + syncTypeBytes.length);
    msg.set(payload, typeBytes.length + syncTypeBytes.length + lenBytes.length);
    msg.set(idBytes, msg.length - idBytes.length);
    this.ws.send(msg);
  }

  private onOpen = () => {
    this.reconnectDelay = 1000;
    this.failuresWithoutOpen = 0;
    this.currentAttemptOpened = true;
    // Only asks what we're missing. Nothing of ours is sent until the room has
    // identified itself.
    this.sendSyncPayload(0, Y.encodeStateVector(this.ydoc));
    this.sendAwareness([this.ydoc.clientID]);
  };

  private sendAwareness(clientIds: number[]) {
    const states = this.awareness.getStates();
    const present = clientIds.filter(id => states.has(id));
    if (present.length === 0) return;
    const update = encodeAwarenessUpdate(this.awareness, present);
    this.send(MSG_AWARENESS, update);
  }

  // Stops for good and tells the editor, which carries on with ordinary saves.
  private fail(reason: string) {
    this.destroyed = true;
    try { this.ws?.close(1000, "sync stopped"); } catch { /* */ }
    // The first connect runs in the constructor, before the caller has its
    // provider reference.
    queueMicrotask(() => { if (!this.disposed) this.options.onFatal?.(reason); });
  }

  private onMessage = (event: MessageEvent) => {
    if (this.destroyed) return;
    const data = new Uint8Array(event.data as ArrayBuffer);
    const [msgType, offset] = readVarUint(data, 0);

    switch (msgType) {
      case MSG_EPOCH: {
        const [len, dataOffset] = readVarUint(data, offset);
        const epoch = new TextDecoder().decode(data.subarray(dataOffset, dataOffset + len));
        if (this.epoch !== null && this.epoch !== epoch) {
          // A new room for the same document. Our Y.Doc shares no history with
          // it, so merging the two would repeat the whole text.
          this.fail("Real-time sync for this document was reset while you were disconnected.");
          return;
        }
        this.epoch = epoch;
        break;
      }
      case MSG_SYNC: {
        if (this.epoch === null) {
          // A server from before epochs expects clients to supply the text.
          this.fail("Annex is being updated. Try again in a few minutes.");
          return;
        }
        const [syncType, syncOffset] = readVarUint(data, offset);
        const [payloadLen, payloadOffset] = readVarUint(data, syncOffset);
        const payload = data.slice(payloadOffset, payloadOffset + payloadLen);

        switch (syncType) {
          case 0: {
            const missing = Y.encodeStateAsUpdate(this.ydoc, payload);
            this.exchanged = true;
            if (this.unsent) {
              this.unsent = false;
              this.sendEdit(1, missing);
              this.options.onSaveState?.();
            } else {
              this.sendSyncPayload(1, missing);
            }
            break;
          }
          case 1:
          case 2: {
            try { Y.applyUpdate(this.ydoc, payload, this.ws); } catch { /* */ }
            // Type 1 is the reply to the state vector we sent on open.
            if (syncType === 1 && !this.synced) {
              this.synced = true;
              this.options.onSynced?.();
            }
            break;
          }
        }
        break;
      }
      case MSG_SAVED: {
        this.confirms = true;
        for (let at = offset; at < data.length;) {
          const [id, next] = readVarUint(data, at);
          this.unconfirmed.delete(id);
          at = next;
        }
        this.awaitConfirmation();
        this.options.onSaveState?.();
        break;
      }
      case MSG_AWARENESS: {
        const [len, dataOffset] = readVarUint(data, offset);
        const update = data.slice(dataOffset, dataOffset + len);
        try { applyAwarenessUpdate(this.awareness, update, this.ws); } catch { /* */ }
        break;
      }
    }
  };

  private onClose = () => {
    if (this.destroyed) return;

    // What wasn't confirmed may be lost with the connection. The next exchange
    // sends whatever the room turns out not to have.
    this.exchanged = false;
    if (this.unconfirmed.size > 0) this.unsent = true;
    this.unconfirmed.clear();
    this.awaitConfirmation();
    this.options.onSaveState?.();

    // Terminal close codes - reconnecting won't help, fall back to non-collab editing.
    // 1008 (policy violation): either the doc size cap was exceeded (room frozen - any
    //   reconnect immediately re-freezes on load) OR the user's access was revoked/demoted
    //   below editor mid-session (a reconnect would just be rejected at the upgrade gate).
    //   Either way it's terminal; the server's reason (shown below) distinguishes them.
    // 1009 (message too big): a frame we sent exceeded MAX_MESSAGE_BYTES. The server rejected
    //   it before applying, but Yjs applied it locally before sending - so our state has
    //   diverged from the server's. Reconnecting recomputes the same too-big diff and loops.
    if (this.lastCloseCode === 1008 || this.lastCloseCode === 1009) {
      // The server's 1009 reason ("message too large") reads awkwardly in the user-facing
      // alert; force the friendly version. For 1008, prefer the server's reason since it
      // may carry useful context.
      const reason = this.lastCloseCode === 1009
        ? "An edit was too large to sync."
        : (this.lastCloseReason || "Document is read-only.");
      this.fail(reason);
      return;
    }

    // If the socket closed without ever firing `open`, the upgrade was rejected
    // (auth failure, project flag turned off, etc.) - give up after a few
    // tries instead of pounding the server every 30s and spamming Vite's WS
    // proxy with ECONNABORTED/ECONNRESET errors.
    if (!this.currentAttemptOpened) {
      this.failuresWithoutOpen++;
      if (this.failuresWithoutOpen >= 5) {
        this.fail("Couldn't reach real-time sync.");
        return;
      }
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectDelay = Math.min(this.reconnectDelay * 2, 30_000);
      this.connect();
    }, this.reconnectDelay);
  };

  private onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === this.ws || this.destroyed) return;
    if (this.exchanged && this.ws?.readyState === WebSocket.OPEN) this.sendEdit(2, update);
    else this.unsent = true;
    this.options.onSaveState?.();
  };

  private onAwarenessUpdate = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    if (origin === this.ws) return;
    this.sendAwareness([...added, ...updated, ...removed]);
  };

  destroy() {
    this.destroyed = true;
    this.disposed = true;
    if (this.reconnectTimer != null) clearTimeout(this.reconnectTimer);
    if (this.confirmTimer !== null) clearTimeout(this.confirmTimer);
    this.ydoc.off("update", this.onDocUpdate);
    this.awareness.off("update", this.onAwarenessUpdate);
    try { this.ws?.close(1000, "unmount"); } catch { /* */ }
  }
}
