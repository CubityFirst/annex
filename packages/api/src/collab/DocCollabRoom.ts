import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import type { Env } from "../index";
import { ROLE_RANK } from "../lib";
import { resolveAccess } from "../lib/access";
import { latestDocRevisionContent, snapshotDocRevision } from "../lib/docOps";
import { mergeSavedText, normalizeNewlines, replaceText } from "./text";
import { accountStanding, IDENTITY_DELETED_SQL, sessionEndedByIdentity, standingFromMirror, type MirrorUser } from "../account/identity";

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
// Sent first on every connection: which incarnation of the room this is. A
// client that reconnects to a different one holds unrelated Yjs history, and
// merging it would duplicate the document, so it must stop syncing instead.
const MSG_EPOCH = 2;
// Edits that are now in storage. A client may end a sync message with a number
// of its own; once what that message carried is stored, the number comes back
// here. An empty one, sent on connecting, says this room does that.
const MSG_SAVED = 3;

// Per-WS-frame ceiling. Legitimate Yjs traffic is small (steady-state edits + awareness are
// well under 1 KB); the only large message is the initial sync of full state from a connecting
// client that edited while offline, which for a markdown doc stays comfortably below this. CF's WS frame cap is ~1 MB,
// so this turns "frame dropped" into "socket closed with reason".
const MAX_MESSAGE_BYTES = 512 * 1024;

// Total Y.Doc state ceiling, measured by Y.encodeStateAsUpdate(...).byteLength. ~40× the
// largest realistic markdown doc + edit history. Crossing this freezes the room so persist()
// is a no-op - on next DO load we start again from the last persisted state.
const MAX_DOC_STATE_BYTES = 2 * 1024 * 1024;

// Y.encodeStateAsUpdate is O(state size) so we only run the full check when accumulated
// delta since the last check exceeds this. Updates are append-merged, so summed delta is
// an upper bound on growth between checks.
const DELTA_RECHECK_BYTES = 64 * 1024;

// This class is on Durable Objects' KV storage backend, where one value holds
// at most 128 KiB, so larger state is split over several keys.
const MAX_VALUE_BYTES = 100 * 1024;
// KV storage takes at most 128 keys per put() or delete().
const MAX_KEYS_PER_CALL = 128;

// Edits reach storage this long after they arrive, batched. The pending timer
// also keeps the room from hibernating (which drops its memory) before then.
const LOG_FLUSH_MS = 2_000;
// Fold the log into a fresh snapshot once it has this many entries. Without a
// bound, non-stop typing (which keeps pushing the persist alarm back) would
// grow it forever.
const MAX_LOG_KEYS = 64;

// Persist this long after the last edit.
const PERSIST_DELAY_MS = 30_000;
const PERSIST_RETRY_MS = 60_000;
// Room state is dropped after this long without anyone connecting.
const ROOM_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// A collab socket is authorized exactly ONCE, at WebSocket upgrade
// (handleCollabUpgrade in index.ts). Every other surface resolves access at read
// time, but nothing tears down a live socket, so a user who loses editor access
// mid-session (direct member removal/demotion, org-member removal, whole-org
// delete) would keep editing until they disconnect. We re-resolve effective
// access for every connected socket, piggybacked on incoming room traffic (no
// timer - WS hibernation is preserved) and throttled to at most once per room
// per this interval, closing any socket that no longer has editor+ (1008). This
// bounds the leak window for an actively-trafficked room to ~this long.
//
// Writes are always cut: a revoked sender's own in-flight frame is dropped (see
// webSocketMessage). The only residual is a revoked user who goes fully idle -
// they keep a read view of FUTURE broadcast edits until ANY participant sends a
// frame, which re-arms this sweep and closes them; a fully idle room broadcasts
// nothing, so there is nothing to leak.
//
// We deliberately do NOT fan a close out from the membership routes: that would
// instantiate one DO per doc across the whole site (or whole org), on every
// membership change - CF subrequest limits + latency - whereas this only ever
// runs in rooms that already hold a live socket.
const AUTH_RECHECK_MS = 15_000;

interface WsAttachment {
  userId: string;
  userName: string;
  clientId: number | null;
  // Auth session row behind the upgrade token; re-checked by revalidateAccess
  // so revoking the session / suspending the account drops the socket.
  // Optional: sockets accepted before this field existed have none.
  sid?: string | null;
  // The editor instance behind this socket; its saves carry the same id.
  editorSession?: string;
}

// The body of PUT https://internal/ - see handleSavedOutside.
export interface SavedOutside {
  content: string;
  // What the saver's edit was based on, or null to replace whatever is there.
  base: string | null;
  // Set when the save came from an editor that syncs through this room.
  editorSession?: string;
}

// Validates that every client state embedded in an awareness update claims the
// connection's authenticated user id. A malicious editor can otherwise inject
// awareness entries carrying another member's identity, spoofing their presence
// avatar / cursor label to everyone else in the room. Returns false on any
// mismatch or malformed payload so the caller drops the update (fail-closed).
// Cursor-only / removal (null) states carry no identity and are allowed.
//
// Wire format mirrors y-protocols `encodeAwarenessUpdate`:
//   varUint count, then per client: varUint clientID, varUint clock,
//   varString JSON.stringify(state).
export function awarenessUpdateIdentityOk(updateBytes: Uint8Array, expectedUserId: string): boolean {
  try {
    const d = decoding.createDecoder(updateBytes);
    const numClients = decoding.readVarUint(d);
    for (let i = 0; i < numClients; i++) {
      decoding.readVarUint(d); // clientID
      decoding.readVarUint(d); // clock
      const stateStr = decoding.readVarString(d);
      if (stateStr === "null") continue; // removal - no identity claimed
      const state = JSON.parse(stateStr) as { user?: { id?: unknown } } | null;
      if (state && state.user && "id" in state.user && state.user.id !== expectedUserId) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function toUint8Array(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  // wrangler dev can deserialize stored Uint8Arrays as plain objects
  if (value && typeof value === "object") {
    try { return new Uint8Array(Object.values(value as Record<string, number>)); } catch { /* */ }
  }
  return null;
}

const pad = (n: number, width: number) => String(n).padStart(width, "0");

// Splits a value into `<name>:0000`, `<name>:0001`, ... (slices are copied:
// storing a view would store its whole backing buffer).
function toChunks(name: string, bytes: Uint8Array): Record<string, Uint8Array> {
  const chunks: Record<string, Uint8Array> = {};
  for (let i = 0, part = 0; i === 0 || i < bytes.length; i += MAX_VALUE_BYTES, part++) {
    chunks[`${name}:${pad(part, 4)}`] = bytes.slice(i, i + MAX_VALUE_BYTES);
  }
  return chunks;
}

// The inverse, for every value under a prefix. `chunks` is in key order.
function fromChunks(chunks: Map<string, unknown>): Uint8Array[] {
  const values = new Map<string, Uint8Array[]>();
  for (const [key, raw] of chunks) {
    const bytes = toUint8Array(raw);
    if (!bytes) throw new Error(`unreadable value at ${key}`);
    const name = key.slice(0, key.lastIndexOf(":"));
    const parts = values.get(name);
    if (parts) parts.push(bytes);
    else values.set(name, [bytes]);
  }
  return [...values.values()].map(parts => {
    const joined = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const part of parts) { joined.set(part, at); at += part.length; }
    return joined;
  });
}

// Storage layout:
//   snap:0:<part>       Yjs state as of the last persist
//   log:<seq>:<part>    updates received since. Non-empty means the room is
//                       ahead of the live R2 body.
//   epoch               id of this incarnation of the room; also "room exists"
//   docKey, editors, lastActivity
//   ydoc                snapshot written by older versions (read-only)
export class DocCollabRoom implements DurableObject {
  private readonly ctx: DurableObjectState;
  private readonly env: Env;

  private ydoc: Y.Doc | null = null;
  private awareness: awarenessProtocol.Awareness | null = null;
  private editors: Map<string, string> | null = null; // userId → userName
  private lastAlarmSetAt = 0;
  private frozen = false;
  // Re-entrancy guard for the session-end checkpoint (see checkpointRevision).
  private checkpointing = false;
  private pendingDeltaBytes = 0;
  // Resolves once the room is loaded; null while it is not in memory. If
  // loading fails nothing is kept, so a half-loaded (empty) doc can never be
  // persisted over the real one.
  private loading: Promise<void> | null = null;
  private epoch = "";
  // Updates not yet in storage, and the storage keys currently in use.
  private pending: Uint8Array[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  // Numbered messages to confirm once `pending` is stored (see MSG_SAVED).
  private unconfirmed: { ws: WebSocket; id: number }[] = [];
  private snapshotKeys: string[] = [];
  private logKeys: string[] = [];
  private logSeq = 0;
  // Counts updates applied to the doc, to tell whether a frame changed it.
  private updateCount = 0;
  // Serialises persist(): an older body must not land after a newer one.
  private persisting: Promise<void> = Promise.resolve();
  // Site id for this room's doc, cached from the connect-time docKey so the
  // access re-check doesn't re-read storage every sweep.
  private projectId: string | null = null;
  // Wall-clock of the last access-revalidation sweep; throttles revalidateAccess.
  private lastAuthSweepAt = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }

  private ensureLoaded(): Promise<void> {
    if (!this.loading) {
      const loading = this.load().catch((err) => {
        if (this.loading === loading) this.teardown();
        throw err;
      });
      this.loading = loading;
    }
    return this.loading;
  }

  private async load(): Promise<void> {
    const storage = this.ctx.storage;
    const [snapshot, log, legacy, epoch, docKey, editors] = await Promise.all([
      storage.list({ prefix: "snap:" }),
      storage.list({ prefix: "log:" }),
      storage.get<unknown>("ydoc"),
      storage.get<string>("epoch"),
      storage.get<string>("docKey"),
      storage.get<{ id: string; name: string }[]>("editors"),
    ]);

    let ydoc = new Y.Doc();
    let restored = false;
    try {
      const state = snapshot.size > 0 ? fromChunks(snapshot)[0] : toUint8Array(legacy);
      const updates = fromChunks(log);
      if (state) {
        Y.applyUpdate(ydoc, state);
        restored = true;
        if (state.byteLength > MAX_DOC_STATE_BYTES) {
          // Persisted snapshot is already over the cap. Freeze immediately so persist() is a
          // no-op - refusing to write the bloat back to R2 is the only useful response here.
          console.error(`[DocCollabRoom] stored state ${state.byteLength}B exceeds cap ${MAX_DOC_STATE_BYTES}B; freezing room`);
          this.frozen = true;
        }
      }
      for (const update of updates) Y.applyUpdate(ydoc, update);
    } catch (err) {
      console.error("[DocCollabRoom] stored state is unreadable, starting again from the saved document:", err);
      ydoc.destroy();
      ydoc = new Y.Doc();
      restored = false;
    }

    // The saved document decides what a room starts from. Someone may have
    // saved, restored a version or used the API since the last session, so a
    // room that nobody is in and that has nothing unsaved adopts it. A room
    // that merely hibernated mid-session (open sockets), or whose last edits
    // never reached R2 (log), is ahead of it and keeps its own text.
    const ytext = ydoc.getText("content");
    let text = ytext.toString();
    const idle = log.size === 0 && this.ctx.getWebSockets().length === 0;
    if (!this.frozen && docKey && (!restored || idle)) {
      const body = await this.env.ASSETS.get(docKey);
      if (body) text = await body.text();
    }

    this.ydoc = ydoc;
    this.editors = new Map((editors ?? []).map(e => [e.id, e.name]));
    this.snapshotKeys = [...snapshot.keys()];
    this.logKeys = [...log.keys()];
    const lastLogKey = this.logKeys.at(-1);
    this.logSeq = lastLogKey ? Number(lastLogKey.split(":")[1]) + 1 : 0;
    // Unreadable state or no state: whatever a client still holds from before
    // is unrelated to what we seed now.
    this.epoch = (restored && epoch) || crypto.randomUUID();
    this.attachListeners(ydoc);

    const before = this.updateCount;
    if (!this.frozen) replaceText(ytext, normalizeNewlines(text));
    // Seeding must be in storage before any client sees it. Seeding the same
    // text again after a restart would make new, unrelated Yjs items, and a
    // client holding the first set would then see the text twice.
    if (this.updateCount !== before || !restored) {
      this.dropPending(); // the snapshot holds it
      await this.writeSnapshot(Y.encodeStateAsUpdate(ydoc), [...this.logKeys], { epoch: this.epoch });
      // So that a room nobody edits is cleaned up too.
      if (!restored) await storage.setAlarm(Date.now() + ROOM_TTL_MS);
    } else if (this.epoch !== epoch) {
      await storage.put("epoch", this.epoch);
    }
  }

  private attachListeners(ydoc: Y.Doc): void {
    const awareness = new awarenessProtocol.Awareness(ydoc);
    // The Awareness constructor starts a 3s setInterval to expire stale clients. That timer
    // prevents WebSocket hibernation, so the DO accrues memory × wall-time billing the entire
    // session. Kill it - webSocketClose already removes awareness state on disconnect.
    clearInterval((awareness as unknown as { _checkInterval: ReturnType<typeof setInterval> })._checkInterval);
    this.awareness = awareness;

    ydoc.on("update", (update: Uint8Array, origin: unknown) => {
      this.updateCount++;
      this.pendingDeltaBytes += update.byteLength;
      this.pending.push(update);
      this.scheduleFlush();
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      const msg = encoding.toUint8Array(encoder);
      for (const ws of this.ctx.getWebSockets()) {
        if (ws !== origin) {
          try { ws.send(msg); } catch { /* socket may be closing */ }
        }
      }
    });

    // Use the captured `awareness` reference - not `this.awareness` - so that if the room is
    // torn down and re-initialised, the old interval callbacks still reference the correct
    // (now-destroyed) instance and don't accidentally encode clients against a fresh meta map.
    awareness.on("update", ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      const changedClients = [...added, ...updated, ...removed];
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_AWARENESS);
      encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, changedClients));
      const msg = encoding.toUint8Array(encoder);
      for (const ws of this.ctx.getWebSockets()) {
        if (ws !== origin) {
          try { ws.send(msg); } catch { /* socket may be closing */ }
        }
      }
    });
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null || this.frozen) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushLog()
        .then(() => (this.logKeys.length > MAX_LOG_KEYS ? this.persist() : undefined))
        .catch(err => console.error("[DocCollabRoom] saving edits failed:", err));
    }, LOG_FLUSH_MS);
  }

  private dropPending(): void {
    if (this.flushTimer !== null) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    this.pending = [];
    this.unconfirmed = [];
  }

  private async flushLog(): Promise<void> {
    const confirm = this.unconfirmed;
    this.unconfirmed = [];
    if (this.pending.length > 0) {
      const entry = toChunks(`log:${pad(this.logSeq++, 8)}`, Y.mergeUpdates(this.pending));
      this.pending = [];
      const parts = Object.entries(entry);
      this.logKeys.push(...Object.keys(entry));
      // As in writeSnapshot(): no awaiting in between keeps the writes atomic.
      const writes: Promise<void>[] = [];
      for (let i = 0; i < parts.length; i += MAX_KEYS_PER_CALL) {
        writes.push(this.ctx.storage.put(Object.fromEntries(parts.slice(i, i + MAX_KEYS_PER_CALL))));
      }
      await Promise.all(writes);
    }
    // Never early, also when another flush is still writing: the runtime holds
    // outgoing messages until earlier writes are on disk, and if one fails it
    // discards them and resets this object (clients then reconnect).
    const bySocket = new Map<WebSocket, number[]>();
    for (const { ws, id } of confirm) bySocket.set(ws, [...(bySocket.get(ws) ?? []), id]);
    for (const [ws, ids] of bySocket) this.sendSaved(ws, ids);
  }

  private sendSaved(ws: WebSocket, ids: number[]): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SAVED);
    for (const id of ids) encoding.writeVarUint(encoder, id);
    try { ws.send(encoding.toUint8Array(encoder)); } catch { /* socket may be closing */ }
  }

  // Stores `state` as the snapshot and drops the log entries it covers. The
  // writes are issued without awaiting in between, which makes them atomic.
  private async writeSnapshot(state: Uint8Array, covered: string[], extra: Record<string, unknown> = {}): Promise<void> {
    const snapshot = toChunks("snap:0", state);
    const stale = [...this.snapshotKeys.filter(k => !(k in snapshot)), ...covered, "ydoc"];
    this.snapshotKeys = Object.keys(snapshot);
    this.logKeys = this.logKeys.filter(k => !covered.includes(k));
    const writes: Promise<unknown>[] = [this.ctx.storage.put({ ...snapshot, ...extra, lastActivity: Date.now() })];
    for (let i = 0; i < stale.length; i += MAX_KEYS_PER_CALL) {
      writes.push(this.ctx.storage.delete(stale.slice(i, i + MAX_KEYS_PER_CALL)));
    }
    await Promise.all(writes);
  }

  // Over the size cap: stop, and forget what was logged since the last persist
  // so the next load starts from the state before the bloat.
  private freeze(stateSize: number): void {
    console.error(`[DocCollabRoom] Y.Doc state ${stateSize}B exceeds cap ${MAX_DOC_STATE_BYTES}B; freezing room`);
    this.frozen = true;
    this.dropPending();
    for (let i = 0; i < this.logKeys.length; i += MAX_KEYS_PER_CALL) {
      this.ctx.storage.delete(this.logKeys.slice(i, i + MAX_KEYS_PER_CALL)).catch(() => { /* */ });
    }
    this.logKeys = [];
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.close(1008, "doc size limit exceeded"); } catch { /* */ }
    }
  }

  private teardown(): void {
    // Destroy awareness first so its setInterval is cleared and no stale update events fire
    // after this room is re-initialised with a new Y.Doc / Awareness pair.
    if (this.awareness) {
      try { this.awareness.destroy(); } catch { /* */ }
      this.awareness = null;
    }
    if (this.ydoc) {
      try { this.ydoc.destroy(); } catch { /* */ }
      this.ydoc = null;
    }
    this.editors = null;
    this.frozen = false;
    this.pendingDeltaBytes = 0;
    this.lastAlarmSetAt = 0;
    this.dropPending();
    this.snapshotKeys = [];
    this.logKeys = [];
    this.epoch = "";
    this.loading = null;
  }

  async fetch(request: Request): Promise<Response> {
    // WebSocket upgrade must be checked first - upgrade requests are GET requests too,
    // so checking method before Upgrade header would intercept them with the wrong branch.
    if (request.headers.get("Upgrade") === "websocket") {
      return this.handleWebSocket(request);
    }

    // Internal - returns and clears the set of users who have contributed edits
    if (request.method === "GET") {
      const stored = await this.ctx.storage.get<{ id: string; name: string }[]>("editors") ?? [];
      await this.ctx.storage.delete("editors");
      if (this.editors) this.editors.clear();
      return new Response(JSON.stringify({ editors: stored }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Internal - the document was saved by something other than this room
    if (request.method === "PUT") {
      await this.handleSavedOutside(await request.json<SavedOutside>());
      return new Response(null, { status: 204 });
    }

    // Internal cleanup - called when the document is deleted
    if (request.method === "DELETE") {
      for (const ws of this.ctx.getWebSockets()) {
        try { ws.close(1001, "Document deleted"); } catch { /* */ }
      }
      this.teardown();
      await this.ctx.storage.deleteAll();
      return new Response(null, { status: 204 });
    }

    return new Response("Method not allowed", { status: 405 });
  }

  // Brings the room in line with a version restore, an API update, or a save
  // from an editor that isn't connected here. Otherwise the room would later
  // mirror its own older text over that save.
  private async handleSavedOutside({ content, base, editorSession }: SavedOutside): Promise<void> {
    if (!(await this.exists())) return; // no room to go stale

    await this.ensureLoaded();
    if (!this.ydoc || this.frozen) return;
    const ytext = this.ydoc.getText("content");
    const next = normalizeNewlines(content);

    // A Save pressed in a connected editor: its edits are already here. If
    // others typed since, put the newer text back over the body it just wrote.
    if (editorSession && this.ctx.getWebSockets().some(ws =>
      (ws.deserializeAttachment() as WsAttachment | null)?.editorSession === editorSession)) {
      if (ytext.toString() !== next) await this.persist();
      return;
    }

    replaceText(ytext, base === null ? next : mergeSavedText(normalizeNewlines(base), next, ytext.toString()));
    await this.persist();
    if (this.ctx.getWebSockets().length === 0) this.teardown();
  }

  private async exists(): Promise<boolean> {
    if (this.loading) return true;
    const known = await this.ctx.storage.get(["epoch", "ydoc"]);
    return known.size > 0;
  }

  private async handleWebSocket(request: Request): Promise<Response> {
    const userId = request.headers.get("X-User-Id") ?? "";
    const userName = safeDecode(request.headers.get("X-User-Name") ?? "");
    const sid = request.headers.get("X-Session-Id") || null;
    const projectId = request.headers.get("X-Project-Id") ?? "";
    const docId = request.headers.get("X-Doc-Id") ?? "";
    const editorSession = new URL(request.url).searchParams.get("session") ?? undefined;
    if (projectId) this.projectId = projectId;

    // Tabs still running a version from before editor sessions existed delete
    // the whole document whenever they reconnect. Turn them away; the editor
    // then carries on with ordinary saves and shows the reason.
    if (!editorSession) {
      const { 0: client, 1: server } = new WebSocketPair();
      server.accept();
      server.close(1008, "Annex was updated. Save your changes, then reload the page to edit together again.");
      return new Response(null, { status: 101, webSocket: client });
    }

    // Load before accepting: load() treats open sockets as a session in progress.
    try {
      if (projectId && docId) await this.ctx.storage.put("docKey", `${projectId}/${docId}`);
      await this.ensureLoaded();
    } catch (err) {
      console.error("[DocCollabRoom] could not load the room:", err);
      return new Response("Room unavailable", { status: 503 }); // the client retries
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ userId, userName, clientId: null, sid, editorSession } satisfies WsAttachment);

    // If the room is frozen on load (persisted state already exceeds the cap), close the
    // socket immediately. Sending sync step1 first would just be wasted bytes, and waiting
    // for the client's first message to close means a slightly worse "open then close" UX.
    if (this.frozen) {
      try { server.close(1008, "doc size limit exceeded"); } catch { /* */ }
      return new Response(null, { status: 101, webSocket: client });
    }

    try {
      const epochEncoder = encoding.createEncoder();
      encoding.writeVarUint(epochEncoder, MSG_EPOCH);
      encoding.writeVarString(epochEncoder, this.epoch);
      server.send(encoding.toUint8Array(epochEncoder));
      this.sendSaved(server, []);

      const syncEncoder = encoding.createEncoder();
      encoding.writeVarUint(syncEncoder, MSG_SYNC);
      syncProtocol.writeSyncStep1(syncEncoder, this.ydoc!);
      server.send(encoding.toUint8Array(syncEncoder));

      const awarenessStates = this.awareness!.getStates();
      if (awarenessStates.size > 0) {
        const awarenessEncoder = encoding.createEncoder();
        encoding.writeVarUint(awarenessEncoder, MSG_AWARENESS);
        encoding.writeVarUint8Array(awarenessEncoder, awarenessProtocol.encodeAwarenessUpdate(this.awareness!, Array.from(awarenessStates.keys())));
        server.send(encoding.toUint8Array(awarenessEncoder));
      }
    } catch (err) {
      console.error("[DocCollabRoom] error sending initial sync state:", err);
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  // Re-resolve effective access for every currently-connected socket and close
  // any whose user no longer has editor+ on the site (membership removed,
  // demoted below editor, org membership revoked, or org deleted). Throttled to
  // once per AUTH_RECHECK_MS and driven by incoming traffic, so it adds no timer
  // and only runs for rooms with live sockets. Returns the set of userIds closed
  // this sweep so the caller can drop the in-flight frame of a now-revoked sender.
  private async revalidateAccess(): Promise<Set<string>> {
    const revoked = new Set<string>();
    const now = Date.now();
    if (now - this.lastAuthSweepAt < AUTH_RECHECK_MS) return revoked;
    this.lastAuthSweepAt = now;

    const sockets = this.ctx.getWebSockets();
    if (sockets.length === 0) return revoked;

    let projectId = this.projectId;
    if (!projectId) {
      const docKey = await this.ctx.storage.get<string>("docKey");
      projectId = docKey ? docKey.split("/")[0] : null;
      this.projectId = projectId;
    }
    if (!projectId) return revoked; // can't resolve without it - fail open (no worse than before)
    const pid = projectId;

    // Resolve every DISTINCT connected user once, in parallel - one indexed read
    // each. editor+ keeps the socket; anything lower (or null = no membership)
    // gets closed. A transient resolver/DB error fails OPEN for that user: we
    // don't tear down a live session over a blip (reconnect re-checks at upgrade).
    const uids = new Set<string>();
    const sids = new Set<string>();
    for (const ws of sockets) {
      const att = ws.deserializeAttachment() as WsAttachment | null;
      if (att?.userId) uids.add(att.userId);
      if (att?.sid) sids.add(att.sid);
    }
    if (uids.size === 0) return revoked;

    // The socket was authenticated once, at upgrade. Re-check the session row
    // and account standing too, so a sign-out, session expiry, a pending admin
    // deletion, or a disable/suspend on the identity service closes it -
    // membership alone wouldn't. Same fail-open rule on a lookup error.
    const sessionOkById = new Map<string, boolean>();
    await Promise.all([...sids].map(async (sid) => {
      try {
        const row = await this.env.DB.prepare(
          `SELECT s.created_at AS session_created_at, s.expires_at, s.revoked_at, s.kind, (d.user_id IS NOT NULL) AS blocked,
                  u.id, u.email, u.name, u.email_verified, u.is_admin, u.status, u.suspended_until, u.created_at,
                  ${IDENTITY_DELETED_SQL}
           FROM sessions s
           JOIN users u ON u.id = s.user_id
           LEFT JOIN user_deletions d ON d.user_id = u.id
           WHERE s.id = ?`,
        ).bind(sid).first<SessionCheckRow>();
        let ok = sessionStillValid(row, now);
        // Live standing from the identity service (cached ~60s per isolate,
        // falls back to the mirror when the service can't be reached).
        // "Sign out everywhere" there ends this session too.
        if (ok && row) {
          const standing = await accountStanding(this.env, row, now);
          ok = standing.ok && !sessionEndedByIdentity(standing, row.session_created_at);
        }
        sessionOkById.set(sid, ok);
      } catch {
        sessionOkById.set(sid, true);
      }
    }));
    const allowedById = new Map<string, boolean>();
    await Promise.all([...uids].map(async (uid) => {
      try {
        const access = await resolveAccess(this.env.DB, pid, uid);
        allowedById.set(uid, access !== null && ROLE_RANK[access.role] >= ROLE_RANK["editor"]);
      } catch {
        allowedById.set(uid, true);
      }
    }));

    // Close every socket whose user lost access. Clean up the closed socket's Yjs
    // awareness explicitly (and broadcast the removal): a server-initiated
    // ws.close() does NOT reliably invoke webSocketClose under this worker's compat
    // date, and the awareness expiry timer is disabled (see ensureLoaded), so
    // without this the revoked user's cursor/avatar would linger for everyone else.
    for (const ws of sockets) {
      const att = ws.deserializeAttachment() as WsAttachment | null;
      const uid = att?.userId;
      if (!att || !uid) continue;
      const sessionDead = att.sid ? sessionOkById.get(att.sid) === false : false;
      if (allowedById.get(uid) === false || sessionDead) {
        // Membership loss revokes the user everywhere in the room; a dead
        // session only revokes that session's sockets.
        revoked.add(sessionDead && allowedById.get(uid) !== false ? `sid:${att.sid}` : uid);
        if (this.awareness && att.clientId != null) {
          try { awarenessProtocol.removeAwarenessStates(this.awareness, [att.clientId], ws); } catch { /* */ }
        }
        try { ws.close(1008, "access revoked"); } catch { /* */ }
      }
    }
    return revoked;
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    // Reject oversized frames before doing any work. String length undercounts UTF-8 bytes
    // but Yjs traffic is binary; a string this long is itself anomalous.
    const messageSize = typeof message === "string" ? message.length : message.byteLength;
    if (messageSize > MAX_MESSAGE_BYTES) {
      try { ws.close(1009, "message too large"); } catch { /* */ }
      return;
    }

    try {
      await this.ensureLoaded();
    } catch (err) {
      // Dropping the frame would leave the sender out of sync without knowing.
      console.error("[DocCollabRoom] could not load the room:", err);
      try { ws.close(1011, "Room unavailable"); } catch { /* */ }
      return;
    }

    try {
      if (this.frozen) {
        try { ws.close(1008, "doc size limit exceeded"); } catch { /* */ }
        return;
      }

      // Re-authorize the room (throttled). If THIS sender just lost access, drop
      // their in-flight frame so a revoked editor's last message can't still
      // mutate the doc after their socket is closed.
      const revoked = await this.revalidateAccess();
      if (revoked.size > 0) {
        const self = ws.deserializeAttachment() as WsAttachment | null;
        if (self?.userId && revoked.has(self.userId)) return;
        if (self?.sid && revoked.has(`sid:${self.sid}`)) return;
      }

      const data = typeof message === "string"
        ? new TextEncoder().encode(message)
        : new Uint8Array(message);

      const decoder = decoding.createDecoder(data);
      const messageType = decoding.readVarUint(decoder);

      switch (messageType) {
        case MSG_SYNC: {
          const replyEncoder = encoding.createEncoder();
          encoding.writeVarUint(replyEncoder, MSG_SYNC);
          const before = this.updateCount;
          try {
            syncProtocol.readSyncMessage(decoder, replyEncoder, this.ydoc!, ws);
          } catch (err) {
            console.error("[DocCollabRoom] sync protocol error:", err);
            break;
          }
          if (encoding.length(replyEncoder) > 1) {
            try { ws.send(encoding.toUint8Array(replyEncoder)); } catch { /* */ }
          }
          // Not only live edits: a reconnecting client sends what it changed
          // while offline as its answer to our state vector.
          if (this.updateCount !== before) {
            // Update was applied to ydoc. If we've absorbed enough delta since the last
            // check, run the (expensive) full state size check and freeze if over cap.
            if (this.pendingDeltaBytes > DELTA_RECHECK_BYTES) {
              this.pendingDeltaBytes = 0;
              const stateSize = Y.encodeStateAsUpdate(this.ydoc!).byteLength;
              if (stateSize > MAX_DOC_STATE_BYTES) {
                this.freeze(stateSize);
                return;
              }
            }

            // Throttle alarm rewrites to once every 5s. Each setAlarm is a storage write,
            // and the previous code rewrote the alarm on every keystroke. The alarm still
            // fires ~30s after the last edit (between 30s and 35s, depending on which
            // 5s bucket the last edit landed in), so persistence behavior is unchanged.
            const now = Date.now();
            if (now - this.lastAlarmSetAt > 5000) {
              this.lastAlarmSetAt = now;
              this.ctx.storage.setAlarm(now + PERSIST_DELAY_MS).catch(() => { /* */ });
            }
            // Track this user as a contributor
            const att = ws.deserializeAttachment() as WsAttachment | null;
            if (att?.userId && this.editors && !this.editors.has(att.userId)) {
              this.editors.set(att.userId, att.userName);
              const list = Array.from(this.editors.entries()).map(([id, name]) => ({ id, name }));
              this.ctx.storage.put("editors", list).catch(() => { /* */ });
            }
          }
          // Also when nothing changed: the room may have had this edit from
          // someone else already, but not stored it yet.
          if (decoding.hasContent(decoder)) {
            this.unconfirmed.push({ ws, id: decoding.readVarUint(decoder) });
            this.scheduleFlush();
          }
          break;
        }
        case MSG_AWARENESS: {
          const updateBytes = decoding.readVarUint8Array(decoder);

          const attachment = ws.deserializeAttachment() as WsAttachment | null;

          // Drop awareness updates that claim any identity other than this
          // connection's authenticated user - prevents presence/cursor
          // impersonation of another member. (Durable edit attribution already
          // uses att.userId, not the client-supplied awareness state.)
          if (attachment?.userId && !awarenessUpdateIdentityOk(updateBytes, attachment.userId)) {
            break;
          }

          if (attachment?.clientId === null) {
            try {
              const d = decoding.createDecoder(updateBytes);
              const numClients = decoding.readVarUint(d);
              if (numClients > 0) {
                const clientId = decoding.readVarUint(d);
                ws.serializeAttachment({ ...attachment, clientId });
              }
            } catch { /* best-effort */ }
          }

          try {
            awarenessProtocol.applyAwarenessUpdate(this.awareness!, updateBytes, ws);
          } catch (err) {
            console.error("[DocCollabRoom] awareness update error:", err);
          }
          break;
        }
      }
    } catch (err) {
      console.error("[DocCollabRoom] webSocketMessage error:", err);
    }
  }

  async webSocketClose(ws: WebSocket, _code: number, _reason: string, _wasClean: boolean): Promise<void> {
    try {
      // A reset or deleted room: loading it here would bring it back.
      if (!(await this.exists())) return;
      await this.ensureLoaded();

      const attachment = ws.deserializeAttachment() as WsAttachment | null;
      if (attachment?.clientId != null) {
        try {
          awarenessProtocol.removeAwarenessStates(this.awareness!, [attachment.clientId], ws);
        } catch { /* */ }
      }

      if (this.ctx.getWebSockets().every(other => other === ws)) await this.endSession();
    } catch (err) {
      console.error("[DocCollabRoom] webSocketClose error:", err);
      this.ctx.storage.setAlarm(Date.now() + PERSIST_RETRY_MS).catch(() => { /* */ });
    }
  }

  // Everyone has left: record the session, save, and let the room go.
  private async endSession(): Promise<void> {
    // Checkpoint revision BEFORE persist(): a doc with no revisions yet
    // compares against the live R2 body as its baseline, and persist() is
    // about to mirror this session's text over it. Fully defensive - a
    // checkpoint failure must never break the persist/eviction path.
    try {
      await this.checkpointRevision();
    } catch (err) {
      console.error("[DocCollabRoom] session-end checkpoint error:", err);
    }
    await this.persist();
    if (this.ctx.getWebSockets().some(ws => ws.readyState === WebSocket.OPEN)) return; // someone joined meanwhile
    // Evict later; a reconnect replaces this with the next edit's alarm.
    this.ctx.storage.setAlarm(Date.now() + ROOM_TTL_MS).catch(() => { /* */ });
    // Drop in-memory ydoc/awareness so the DO can be evicted instead of sitting idle
    this.teardown();
  }

  async webSocketError(ws: WebSocket, error: unknown): Promise<void> {
    console.error("[DocCollabRoom] webSocketError:", error);
    try { ws.close(1011, "Internal error"); } catch { /* */ }
  }

  async alarm(): Promise<void> {
    try {
      const empty = this.ctx.getWebSockets().length === 0;
      // `lastActivity` is written with every snapshot. If it is unset, the room
      // has edits that never got that far - default to "now" so they are
      // persisted here instead of being wiped.
      const lastActivity = await this.ctx.storage.get<number>("lastActivity") ?? Date.now();
      const unsaved = this.pending.length > 0
        || (await this.ctx.storage.list({ prefix: "log:", limit: 1 })).size > 0;
      if (empty && !unsaved && Date.now() - lastActivity >= ROOM_TTL_MS) {
        this.teardown();
        await this.ctx.storage.deleteAll();
        return;
      }
      // The room may have hibernated since the edit that set this alarm.
      await this.ensureLoaded();
      if (empty) await this.endSession();
      else await this.persist();
    } catch (err) {
      console.error("[DocCollabRoom] alarm error:", err);
      this.ctx.storage.setAlarm(Date.now() + PERSIST_RETRY_MS).catch(() => { /* */ });
    }
  }

  // Session-end checkpoint: when the last socket closes and this session had
  // edits (tracked editors set non-empty) that nobody explicitly saved, write
  // a revision through the shared side-effect chain (v/ snapshot,
  // asset_revisions row, FTS, doc-link graph, AI-summary invalidation,
  // docs.updated_at) so the session leaves a history entry and none of those
  // indexes go stale. Attributed to the first tracked editor, with the full
  // editor list as contributors when there was more than one; changelog NULL.
  // Deliberately NOT run from the alarm-driven persist - only on session end -
  // so long sessions don't spam revisions.
  private async checkpointRevision(): Promise<void> {
    if (!this.ydoc || this.frozen) return;
    if (!this.editors || this.editors.size === 0) return;
    // Two sockets closing back-to-back can both observe getWebSockets() empty
    // and race into this method; the baseline read awaits D1/R2 (not DO
    // storage), so the input gate alone doesn't serialize them. The in-memory
    // flag makes the second caller a no-op instead of a duplicate revision.
    if (this.checkpointing) return;
    this.checkpointing = true;
    try {
      const docKey = await this.ctx.storage.get<string>("docKey");
      if (!docKey) return;
      const slash = docKey.indexOf("/");
      if (slash <= 0) return;
      const projectId = docKey.slice(0, slash);
      const docId = docKey.slice(slash + 1);

      const text = this.ydoc.getText("content").toString();

      // Same baseline as applyDocUpdate: the latest revision's content, falling
      // back to the live R2 body for docs with no revisions yet. Runs BEFORE
      // persist() mirrors the Y text over the live body, so the fallback still
      // reflects the pre-session content. The (cheap, PK) title lookup runs
      // concurrently with the baseline read instead of after it.
      const [baseline, doc] = await Promise.all([
        latestDocRevisionContent(this.env, projectId, docId),
        this.env.DB.prepare("SELECT title FROM docs WHERE id = ?").bind(docId).first<{ title: string }>(),
      ]);
      const oldContent = baseline !== null ? baseline : await (async () => {
        const obj = await this.env.ASSETS.get(docKey);
        return obj ? await obj.text() : "";
      })();
      if (text === oldContent) return;
      if (!doc) return; // doc deleted while the room was open

      const editors = Array.from(this.editors.entries()).map(([id, name]) => ({ id, name }));
      await snapshotDocRevision(this.env, {
        projectId,
        docId,
        content: text,
        title: doc.title,
        editorId: editors[0].id,
        editorName: editors[0].name,
        changelog: null,
        contributors: editors.length > 1 ? JSON.stringify(editors) : null,
      });

      // Mirror the internal /contributors GET: the tracked set is consumed by
      // the revision that captured it.
      await this.ctx.storage.delete("editors");
      this.editors.clear();
    } finally {
      this.checkpointing = false;
    }
  }

  // Mirrors the document to R2 and folds the log into a new snapshot.
  private persist(): Promise<void> {
    const run = this.persisting.then(() => this.persistNow());
    this.persisting = run.catch(() => { /* reported to this caller, not the next */ });
    return run;
  }

  private async persistNow(): Promise<void> {
    await this.flushLog();
    const docKey = await this.ctx.storage.get<string>("docKey");
    // Refuse to write bloated state back to R2. The previously-good snapshot already in
    // storage is what we want a future load to restore from.
    if (!this.ydoc || this.frozen) return;

    // Taken together, so the snapshot never holds an edit the R2 body lacks
    // without a log entry to say so.
    const ydoc = this.ydoc;
    const state = Y.encodeStateAsUpdate(ydoc);
    const text = ydoc.getText("content").toString();
    const covered = [...this.logKeys];

    // An empty text is written too: a collaborative delete-all must overwrite
    // the old R2 body or it would come back.
    if (docKey) await this.env.ASSETS.put(docKey, text);
    if (this.ydoc !== ydoc) return; // reset or deleted meanwhile
    await this.writeSnapshot(state, covered);
  }
}

// X-User-Name arrives URI-encoded (see index.ts) so non-Latin-1 names survive
// the Headers API; tolerate a raw value from an older worker during deploys.
function safeDecode(v: string): string {
  try { return decodeURIComponent(v); } catch { return v; }
}

export interface SessionCheckRow extends MirrorUser {
  session_created_at: number;
  expires_at: number;
  revoked_at: number | null;
  kind: string;
  blocked: number;
}

// Mirrors loadCurrentSession's session gates (revoked, expired, wrong kind,
// blocked by a pending admin deletion) plus the mirror's last known standing.
// A missing row = invalid.
export function sessionStillValid(
  row: Pick<SessionCheckRow, "expires_at" | "revoked_at" | "kind" | "blocked" | "status" | "suspended_until" | "is_admin"> | null,
  now: number,
): boolean {
  if (!row) return false;
  if (row.revoked_at !== null) return false;
  if (row.expires_at <= now) return false;
  if (row.kind !== "app") return false;
  if (row.blocked) return false;
  return standingFromMirror(row, now).ok;
}
