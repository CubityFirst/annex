// Saving site settings or a logo, through the real handler on real SQLite with
// the real role check: the response must be exactly the stored row, and each
// save must cost the expected number of D1 round trips.
import { describe, it, expect, vi } from "vitest";
import { handleProjects } from "./projects";
import { createSqliteD1 } from "../test/sqliteD1";

type Env = Parameters<typeof handleProjects>[1];
const user = { userId: "user-1", email: "a@example.com", name: "Owner" } as unknown as Parameters<typeof handleProjects>[2];
const T0 = "2026-01-01T00:00:00.000Z";

function setup() {
  const { db, sqlite } = createSqliteD1();
  // features = -1: every feature flag on.
  sqlite.prepare(
    `INSERT INTO projects (id, name, description, owner_id, created_at, features, vanity_slug, logo_square_updated_at, logo_wide_updated_at)
     VALUES ('p1', 'Site', 'About', 'user-1', ?, -1, 'first-site', ?, ?), ('p2', 'Other', NULL, 'user-2', ?, -1, 'taken-slug', NULL, NULL)`,
  ).run(T0, T0, T0, T0);
  sqlite.prepare(
    `INSERT INTO project_members (id, project_id, user_id, email, name, role, invited_by, created_at, accepted)
     VALUES ('m1', 'p1', 'user-1', 'a@example.com', 'Owner', 'admin', 'user-1', ?, 1)`,
  ).run(T0);

  // One entry per D1 round trip: each first/all/run/raw, or one whole batch.
  const trips: string[] = [];
  const hooks: { beforeTrip?: (sql: string) => void } = {};
  const wrap = (stmt: D1PreparedStatement, sql: string): D1PreparedStatement =>
    new Proxy(stmt, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (prop === "bind") return wrap(value.apply(target, args) as D1PreparedStatement, sql);
          trips.push(sql);
          hooks.beforeTrip?.(sql);
          return value.apply(target, args) as unknown;
        };
      },
    });
  const DB = {
    prepare: (sql: string) => wrap(db.prepare(sql), sql),
    batch: (stmts: D1PreparedStatement[]) => { trips.push("batch"); return db.batch(stmts); },
  };
  const ASSETS = { put: vi.fn(async () => undefined), delete: vi.fn(async () => undefined) };
  const env = { DB, ASSETS } as unknown as Env;

  const send = (method: string, path: string, init: RequestInit = {}) => {
    const url = new URL(`http://localhost${path}`);
    return handleProjects(new Request(url, { method, ...init }), env, user, url);
  };
  const patch = (body: unknown) =>
    send("PATCH", "/projects/p1", { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const uploadLogo = (variant: string) => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array([1, 2, 3])], "logo.png", { type: "image/png" }));
    return send("POST", `/projects/p1/logo/${variant}`, { body: form });
  };
  const removeLogo = (variant: string) => send("DELETE", `/projects/p1/logo/${variant}`);
  const stored = () => sqlite.prepare("SELECT * FROM projects WHERE id = 'p1'").get() as Record<string, unknown>;
  return { sqlite, trips, hooks, ASSETS, patch, uploadLogo, removeLogo, stored };
}

// Compared as text, so column order, key set and value types all count.
async function expectStoredRow(res: Response, stored: Record<string, unknown>) {
  expect(res.status).toBe(200);
  expect(await res.text()).toBe(JSON.stringify({ ok: true, data: stored }));
}

describe("saving a site returns the stored row", () => {
  it("PATCH with every plain setting", async () => {
    const t = setup();
    const res = await t.patch({
      name: "  Renamed  ", description: null, publishedAt: "2026-02-02T00:00:00.000Z", changelogMode: "enforced",
      vanitySlug: "new-slug", aiEnabled: true, aiSummarizationType: "automatic", graphEnabled: true,
      publishedGraphEnabled: true, graphTagColors: [{ tag: "a", color: "#fff" }],
    });
    const row = t.stored();
    expect(row).toMatchObject({
      name: "Renamed", description: null, changelog_mode: "enforced", vanity_slug: "new-slug",
      ai_enabled: 1, graph_enabled: 1, published_graph_enabled: 1, graph_tag_colors: '[{"tag":"a","color":"#fff"}]',
    });
    await expectStoredRow(res, row);
  });

  it("PATCH that creates the home doc", async () => {
    const t = setup();
    const res = await t.patch({ homeDocEnabled: true });
    expect(t.stored().home_doc_id).toEqual(expect.any(String));
    await expectStoredRow(res, t.stored());
  });

  it("PATCH with a value the column converts (number into TEXT)", async () => {
    const t = setup();
    const res = await t.patch({ description: 5, publishedAt: 7 });
    expect(typeof t.stored().description).toBe("string");
    await expectStoredRow(res, t.stored());
  });

  it.each(["square", "wide"])("%s logo upload", async (variant) => {
    const t = setup();
    const res = await t.uploadLogo(variant);
    expect(t.ASSETS.put).toHaveBeenCalledTimes(1);
    expect(t.stored()[`logo_${variant}_updated_at`]).not.toBe(T0);
    await expectStoredRow(res, t.stored());
  });

  it.each(["square", "wide"])("%s logo removal", async (variant) => {
    const t = setup();
    const res = await t.removeLogo(variant);
    expect(t.ASSETS.delete).toHaveBeenCalledTimes(1);
    expect(t.stored()[`logo_${variant}_updated_at`]).toBeNull();
    await expectStoredRow(res, t.stored());
  });

  it("409s a vanity slug another site holds, and changes nothing", async () => {
    const t = setup();
    const before = t.stored();
    const res = await t.patch({ name: "Renamed", vanitySlug: "taken-slug" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "Already exists", status: 409 });
    expect(t.stored()).toEqual(before);
  });

  it.each([
    ["PATCH", (t: ReturnType<typeof setup>) => t.patch({ name: "Renamed" })],
    ["logo upload", (t: ReturnType<typeof setup>) => t.uploadLogo("square")],
    ["logo removal", (t: ReturnType<typeof setup>) => t.removeLogo("square")],
  ])("%s answers ok with null when the site is deleted mid-request", async (_name, save) => {
    const t = setup();
    t.hooks.beforeTrip = (sql) => {
      if (sql.startsWith("UPDATE projects")) t.sqlite.exec("DELETE FROM projects WHERE id = 'p1'");
    };
    const res = await save(t);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"ok":true,"data":null}');
  });
});

describe("turning the home doc on and off", () => {
  it("creates an empty, searchable Home doc once and unlinks it again", async () => {
    const t = setup();
    const res = await t.patch({ homeDocEnabled: true });
    expect(res.status).toBe(200);
    const { data } = await res.json() as { data: { home_doc_id: string } };
    expect(data).toEqual(t.stored());
    const docs = t.sqlite.prepare("SELECT id, title, project_id, author_id, folder_id, sidebar_position, tags, slug, published_at FROM docs").all();
    expect(docs).toEqual([{
      id: data.home_doc_id, title: "Home", project_id: "p1", author_id: "user-1",
      folder_id: null, sidebar_position: null, tags: null, slug: null, published_at: null,
    }]);
    expect(t.ASSETS.put).toHaveBeenCalledWith(`p1/${data.home_doc_id}`, "");
    expect(t.sqlite.prepare("SELECT doc_id, title, body FROM docs_fts").all()).toEqual([{ doc_id: data.home_doc_id, title: "Home", body: "" }]);

    await t.patch({ homeDocEnabled: true });
    expect(t.stored().home_doc_id).toBe(data.home_doc_id);
    await t.patch({ homeDocEnabled: false });
    expect(t.stored().home_doc_id).toBeNull();
  });
});

describe("saving a site: D1 round trips", () => {
  it.each([
    // role check + save
    ["PATCH name", 2, (t: ReturnType<typeof setup>) => t.patch({ name: "Renamed" })],
    // role check + feature check + save
    ["PATCH vanity slug", 3, (t: ReturnType<typeof setup>) => t.patch({ vanitySlug: "new-slug" })],
    ["logo upload", 2, (t: ReturnType<typeof setup>) => t.uploadLogo("square")],
    ["logo removal", 2, (t: ReturnType<typeof setup>) => t.removeLogo("square")],
  ])("%s takes %i", async (_name, expected, save) => {
    const t = setup();
    expect((await save(t)).status).toBe(200);
    expect(t.trips).toHaveLength(expected);
  });
});
