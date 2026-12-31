# Realtime Collaboration

Yjs-based realtime co-editing for docs, gated per-project by a feature flag and served from a Durable Object behind the API worker. Read this before touching `DocCollabRoom`, the `/api/docs/:id/collab` WebSocket route, `CollabProvider`, `EditorPresence`, or anything wiring the `collab` prop on `WysiwygEditor`.

## Feature flag

Enabled per-project via `projects.features & 4` (`ProjectFeatures.REALTIME`). Toggle in the admin panel.

## Architecture

Browser ↔ WebSocket `/api/docs/:id/collab?token=<jwt>` ↔ API Worker (auth + flag check) ↔ `DocCollabRoom` Durable Object (Yjs CRDT server, WebSocket hibernation).

## Key files

- `packages/api/src/collab/DocCollabRoom.ts` - Durable Object; holds `Y.Doc` in memory, logs edits to its own storage within ~2s, mirrors the text to R2 via a debounced alarm after edits and on last-client-close. See "Who owns the text" below. The Awareness `_checkInterval` is cleared at construction to allow WebSocket hibernation, and `teardown()` is called when the last client disconnects so the DO can be evicted.
- **Session-end checkpoint revision**: when the LAST socket closes (before `persist()`), if the tracked editors set is non-empty and the text differs from the latest revision's content, the DO writes a revision via `snapshotDocRevision` (attributed to the first tracked editor, full editor list as `contributors` when >1) and clears the editors set. This guarantees collab sessions that end without an explicit save still leave a history entry and keep FTS/doc-links/AI-summary fresh. Deliberately NOT run from the alarm path (would spam revisions mid-session). Related invariant: `applyDocUpdate`'s "did content change?" baseline is the **latest revision's content** (`latestDocRevisionContent`), NOT the live R2 body - the DO mirrors Y text over the live body, which used to make post-mirror explicit saves silently no-op (dropping revisions + changelogs).
- `packages/frontend/src/components/wysiwyg/WysiwygEditor.tsx` - CodeMirror 6 editor used universally (flag-on and flag-off); Yjs/WebSocket extensions only wired when the `collab` prop is set.
- `packages/frontend/src/components/EditorPresence.tsx` - title-bar avatars (first 3 + "+N" overflow popover) fed from Yjs awareness state.
- `packages/frontend/src/lib/userColor.ts` - deterministic HSL color from user UUID.

## Who owns the text

- **The room seeds itself from the live R2 body; clients never insert the document.** `WysiwygEditor` starts as a plain editor on the copy the page loaded and binds to the `Y.Doc` in `joinRoom()` once the first sync is in, carrying over anything typed meanwhile. A client that inserts (or deletes) "its" copy duplicates or wipes the document for everyone.
- **Epoch.** Each incarnation of a room has a random id, sent first on every connection (`MSG_EPOCH`). A client that reconnects to a different epoch stops syncing (`onFatal`) - its history is unrelated and merging would repeat the text. Anything that makes the room start over must go through `deleteAll()` so the epoch changes, and seeding must reach storage before a client sees it.
- **Storage** (KV backend, 128 KiB per value): `snap:*` = state at the last persist, `log:*` = updates since, both split into chunks. A non-empty log means the room is ahead of R2. The 2s flush timer also stops the object hibernating with edits only in memory.
- **Saves made outside the room** (version restore, `/v1`, an editor that isn't connected) reach it from `applyDocUpdate` as an internal `PUT`: a restore replaces the live text, other saves are merged with it (the save wins where they overlap). A PUT from a connected editor carries `editorSession` and is ignored, since the room already has those edits. On top of that, a room nobody is in and with an empty log adopts the R2 body when it loads. **Any new code that writes a doc's live R2 body must go through `applyDocUpdate`.**
- Shared text only ever contains `\n`; CodeMirror offsets break on `\r\n`.
- Sockets without a `?session=` id are closed with 1008: they come from tabs loaded before this design, which wipe the document when they reconnect.
- Tests: `roomLifecycle.test.ts` (hibernation, crashes, outside saves), `WysiwygEditor.collab.test.tsx` (editor + provider).

## WebSocket auth

Token passed as `?token=` (browsers can't set headers on WS); API worker re-wraps it as `Authorization: Bearer` and calls `authenticate()`, which verifies the Annex session inline against cubedocs-main (see CLAUDE.md "Auth"). Live sockets are re-checked periodically (`revalidateAccess`): session row, admin-deletion block, and identity standing.

The API worker hands identity to the DO via `X-User-Id` / `X-User-Name` (URI-encoded) / `X-Project-Id` / `X-Doc-Id` / `X-Session-Id`, always set with `Headers.set` so a client can't smuggle its own copies (a record spread of `request.headers` would *append* them). Sockets are authorized once at upgrade, so `DocCollabRoom.revalidateAccess` (throttled to `AUTH_RECHECK_MS`, driven by traffic) re-checks both effective role (editor+) and the socket's auth session (`sessionStillValid`: revoked / expired / force-password-change / disabled / suspended) and closes failures with 1008. Lookup errors fail open.

## DO room key

`${projectId}:${docId}` - one room per document.

## Reconnect backoff

`CollabProvider` uses a single once-fired `onDisconnect` handler (covers both `close` and `error` events) with exponential backoff starting at 1s, capped at 30s, reset to 1s on successful open. This prevents double-reconnect spam. After 5 attempts that never open it gives up and calls `onFatal`, and the page falls back to ordinary saves.

## Unsaved-edits warning

The client numbers its edits (a trailing varuint on the sync frame) and the room answers with `MSG_SAVED` once they are in storage, so `CollabProvider.saveState` knows where this editor's typing is: `saved`, `saving` (sent, not confirmed) or `unsaved` (disconnected, or no confirmation for 6s, which usually means a dead connection the browser hasn't noticed). `DocPage` warns on closing the tab for the last two. Leaving the editor within the app warns only on `unsaved`, because it closes the socket in order and the room stores what it was sent. The number travels **inside** the edit's own frame: frames can be handled out of order while `revalidateAccess` awaits D1. A room that doesn't open with an empty `MSG_SAVED` (an older API) gets no numbers, and its edits count as saved once sent.

## Enabling for a project locally

With `pnpm dev` running (the helper writes the shared local D1 through the api dev server):

```
node scripts/d1-local.mjs main "UPDATE projects SET features = features | 4 WHERE id = '<projectId>';"
```
