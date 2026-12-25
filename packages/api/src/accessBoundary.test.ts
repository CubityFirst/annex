// The two access boundaries that span several modules, driven through the
// worker's own fetch handler with real sessions, real API keys and real SQLite:
//   - a scoped API key only ever acts on its own site, within its scope and its
//     owner's live role, and never outside /v1;
//   - an org member's role reaches every site in the org, and stops when the
//     membership does.

import { describe, it, expect, beforeEach } from "vitest";
import { createSqliteD1, type SqliteD1 } from "./test/sqliteD1";
import { seedSession } from "./test/session";
import { hashApiKey } from "./lib/apiKeys";
import worker, { type Env } from "./index";

const T = "2026-10-01T00:00:00.000Z";

let api: SqliteD1;
let store: Map<string, string>;

const assets = {
  get: async (key: string) => (store.has(key) ? { text: async () => store.get(key)! } : null),
  put: async (key: string, body: string) => { store.set(key, body); },
  delete: async (keys: string | string[]) => { for (const k of [keys].flat()) store.delete(k); },
  list: async () => ({ objects: [], truncated: false, delimitedPrefixes: [] }),
};

function call(method: string, path: string, credential: string, body?: unknown) {
  const env = { DB: api.db, ASSETS: assets, JWT_SECRET: "test-secret", OIDC_ISSUER: "https://auth.example" } as unknown as Env;
  return worker.fetch(new Request(`http://localhost${path}`, {
    method,
    headers: { Authorization: `Bearer ${credential}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  }), env);
}

const status = async (...args: Parameters<typeof call>) => (await call(...args)).status;
const data = async <D>(res: Response) => ((await res.json()) as { data: D }).data;
const exec = (sql: string, ...args: (string | number | null)[]) => { api.sqlite.prepare(sql).run(...args); };

function addSite(id: string, ownerId: string, orgId: string | null = null) {
  exec("INSERT INTO projects (id, name, owner_id, organization_id, created_at) VALUES (?, ?, ?, ?, ?)", id, id, ownerId, orgId, T);
  addMember(id, ownerId, "owner");
}
function addMember(siteId: string, userId: string, role: string) {
  exec(
    "INSERT INTO project_members (id, project_id, user_id, email, name, role, invited_by, created_at, accepted) VALUES (?, ?, ?, ?, ?, ?, 'x', ?, 1)",
    `${siteId}-${userId}`, siteId, userId, `${userId}@example.com`, userId, role, T,
  );
}
function addDoc(id: string, siteId: string) {
  exec("INSERT INTO docs (id, title, project_id, author_id, created_at, updated_at) VALUES (?, ?, ?, 'x', ?, ?)", id, id, siteId, T, T);
  store.set(`${siteId}/${id}`, `# ${id}`);
}
async function addKey(userId: string, siteId: string, scope: "read" | "readwrite", canInvite = false): Promise<string> {
  const secret = `annx_${userId}_${siteId}_${scope}_${canInvite}_0123456789abcdefghij`;
  exec(
    "INSERT INTO api_keys (id, user_id, project_id, name, key_hash, key_prefix, scope, can_invite, created_at) VALUES (?, ?, ?, 'k', ?, ?, ?, ?, ?)",
    secret, userId, siteId, await hashApiKey(secret), secret.slice(0, 11), scope, canInvite ? 1 : 0, T,
  );
  return secret;
}

let owner: string;
let other: string;

beforeEach(async () => {
  api = createSqliteD1();
  store = new Map();
  owner = await seedSession(api.sqlite, { userId: "owner" });
  other = await seedSession(api.sqlite, { userId: "other" });
});

describe("scoped API keys", () => {
  beforeEach(() => {
    addSite("a", "owner");
    addSite("b", "other");
    addDoc("doc-a", "a");
    addDoc("doc-b", "b");
  });

  it("can't reach another site's docs, even with every capability", async () => {
    const key = await addKey("owner", "a", "readwrite", true);
    expect(await status("GET", "/v1/docs/doc-a", key)).toBe(200);
    expect(await status("GET", "/v1/docs/doc-b", key)).toBe(404);
    expect(await status("PATCH", "/v1/docs/doc-b", key, { title: "hijack" })).toBe(404);
    expect(await status("DELETE", "/v1/docs/doc-b", key)).toBe(404);
    expect(api.sqlite.prepare("SELECT title FROM docs WHERE id = 'doc-b'").get()).toEqual({ title: "doc-b" });
    expect((await data<{ id: string }[]>(await call("GET", "/v1/docs", key))).map(d => d.id)).toEqual(["doc-a"]);
  });

  it("only work on /v1, and /v1 only takes keys", async () => {
    const key = await addKey("owner", "a", "readwrite", true);
    expect(await status("GET", "/projects", key)).toBe(401);
    expect(await status("GET", "/docs/doc-a", key)).toBe(401);
    expect(await status("GET", "/projects", owner)).toBe(200);
    expect(await status("GET", "/v1/docs", owner)).toBe(401);
  });

  it("a read key reads but is refused every write and all member access", async () => {
    const key = await addKey("owner", "a", "read");
    expect(await status("GET", "/v1/docs/doc-a", key)).toBe(200);
    expect(await status("POST", "/v1/docs", key, { title: "no" })).toBe(403);
    expect(await status("PATCH", "/v1/docs/doc-a", key, { title: "no" })).toBe(403);
    expect(await status("DELETE", "/v1/docs/doc-a", key)).toBe(403);
    expect(await status("GET", "/v1/members", key)).toBe(403);
    expect(await status("POST", "/v1/members", key, { email: "x@example.com", role: "viewer" })).toBe(403);
  });

  it("a read-write key creates, edits and deletes, but can't move a doc into an unknown folder", async () => {
    const key = await addKey("owner", "a", "readwrite");
    const created = await call("POST", "/v1/docs", key, { title: "New", content: "# New" });
    expect(created.status).toBe(201);
    const { id } = await data<{ id: string }>(created);
    expect(await data(await call("PATCH", `/v1/docs/${id}`, key, { title: "Renamed" }))).toMatchObject({ title: "Renamed" });
    expect(await status("PATCH", `/v1/docs/${id}`, key, { folderId: "nope" })).toBe(400);
    expect(await status("DELETE", `/v1/docs/${id}`, key)).toBe(200);
    expect(await status("GET", `/v1/docs/${id}`, key)).toBe(404);
  });

  it("are capped by the owner's live role and die with their membership", async () => {
    addMember("a", "other", "viewer");
    const key = await addKey("other", "a", "readwrite", true);
    expect(await status("GET", "/v1/docs", key)).toBe(200);
    expect(await status("POST", "/v1/docs", key, { title: "no" })).toBe(403);
    expect(await status("POST", "/v1/members", key, { email: "x@example.com", role: "viewer" })).toBe(403);

    expect(await status("DELETE", "/projects/a/members/other", owner)).toBe(200);
    expect(await status("GET", "/v1/docs", key)).toBe(403);
  });
});

describe("organization roles reach the org's sites", () => {
  beforeEach(() => {
    exec("INSERT INTO organizations (id, name, owner_id, created_at) VALUES ('org', 'Acme', 'owner', ?)", T);
    for (const [user, role] of [["owner", "owner"], ["other", "editor"]]) {
      exec(
        "INSERT INTO organization_members (id, organization_id, user_id, email, name, role, invited_by, created_at, accepted) VALUES (?, 'org', ?, ?, ?, ?, 'x', ?, 1)",
        `om-${user}`, user, `${user}@example.com`, user, role, T,
      );
    }
    addSite("in-org", "owner", "org");
    addSite("private", "owner");
  });

  const newDoc = (projectId: string) => status("POST", "/docs", other, { title: "By other", content: "x", projectId });

  it("an org editor can read and write the org's sites, not the owner's other sites", async () => {
    expect(await data(await call("GET", "/projects/in-org", other))).toMatchObject({ role: "editor", organization_name: "Acme" });
    expect(await newDoc("in-org")).toBe(201);
    expect(await status("GET", "/projects/private", other)).toBe(404);
    expect(await newDoc("private")).toBe(403);
    expect(await status("DELETE", "/projects/in-org", other)).toBe(404);
  });

  it.each([
    ["removed by the owner", () => owner],
    ["leaving on their own", () => other],
  ])("access ends at once for a member %s", async (_how, actor) => {
    expect(await status("DELETE", "/organizations/org/members/other", actor())).toBe(200);
    expect(await status("GET", "/projects/in-org", other)).toBe(404);
    expect(await newDoc("in-org")).toBe(403);
  });

  it("a pending invite grants nothing", async () => {
    exec("UPDATE organization_members SET accepted = 0 WHERE user_id = 'other'");
    expect(await status("GET", "/projects/in-org", other)).toBe(404);
  });

  it("the org owner owns a member's site too; attach and detach open and close access", async () => {
    addSite("theirs", "other", "org");
    expect(await status("DELETE", "/projects/theirs", owner)).toBe(200);

    expect(await status("POST", "/organizations/org/projects/private/attach", owner)).toBe(200);
    expect(await status("GET", "/projects/private", other)).toBe(200);
    expect(await status("DELETE", "/organizations/org/projects/private/attach", owner)).toBe(200);
    expect(await status("GET", "/projects/private", other)).toBe(404);
  });

  it("a site owner ejected from the org can still detach their own site", async () => {
    addSite("theirs", "other", "org");
    expect(await status("DELETE", "/organizations/org/members/other", owner)).toBe(200);
    expect(await status("DELETE", "/organizations/org/projects/theirs/attach", other)).toBe(200);
    expect(await data(await call("GET", "/projects/theirs", other))).toMatchObject({ role: "owner", organization_id: null });
  });

  it("deleting the org is owner-only and keeps its sites", async () => {
    expect(await status("DELETE", "/organizations/org", other)).toBe(403);
    expect(await status("DELETE", "/organizations/org", owner)).toBe(200);
    expect(await status("GET", "/projects/in-org", owner)).toBe(200);
    expect(await status("GET", "/projects/in-org", other)).toBe(404);
  });
});
