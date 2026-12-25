import { describe, it, expect } from "vitest";
import { createSqliteD1 } from "../test/sqliteD1";
import type { Session } from "../lib";
import type { Env } from "../index";
import { handleDocs } from "./docs";
import { handleFiles } from "./files";
import { handleFolders } from "./folders";

// The three lists the app asks for again on every page move, on real SQLite.
const LISTS = [
  { name: "docs", handler: handleDocs, path: "/docs?projectId=p1", change: "UPDATE docs SET title = 'Renamed' WHERE id = (SELECT MIN(id) FROM docs)" },
  { name: "folders", handler: handleFolders, path: "/folders?projectId=p1&all=1", change: "UPDATE folders SET name = 'Renamed' WHERE id = (SELECT MIN(id) FROM folders)" },
  { name: "files", handler: handleFiles, path: "/files?projectId=p1", change: "UPDATE files SET name = 'Renamed' WHERE id = (SELECT MIN(id) FROM files)" },
];

function setup(docs: number) {
  const { db, sqlite } = createSqliteD1();
  sqlite.exec(`
    INSERT INTO projects (id, name, owner_id, created_at) VALUES ('p1', 'Site', 'u1', '2026-01-01');
    INSERT INTO project_members (id, project_id, user_id, email, name, role, invited_by, created_at, accepted)
      VALUES ('m1', 'p1', 'u1', 'u1@example.com', 'One', 'owner', 'u1', '2026-01-01', 1);
  `);
  const folder = sqlite.prepare("INSERT INTO folders (id, name, type, project_id, created_at) VALUES (?, ?, 'docs', 'p1', '2026-01-01T00:00:00.000Z')");
  const doc = sqlite.prepare("INSERT INTO docs (id, title, project_id, author_id, created_at, updated_at) VALUES (?, ?, 'p1', 'u1', ?, ?)");
  const file = sqlite.prepare("INSERT INTO files (id, name, mime_type, size, project_id, uploaded_by, created_at) VALUES (?, ?, 'image/png', ?, 'p1', 'u1', ?)");
  for (let i = 0; i < docs; i++) {
    const at = new Date(1.76e12 + i * 7_654_321).toISOString();
    doc.run(crypto.randomUUID(), `A page about number ${i * 7919}`, at, at);
    if (i % 12 === 0) folder.run(crypto.randomUUID(), `Folder ${i}`);
    if (i % 5 === 0) file.run(crypto.randomUUID(), `picture-${i}.png`, 1000 + i * 37, at);
  }
  const env = { DB: db, JWT_SECRET: "x" } as unknown as Env;
  const get = (list: typeof LISTS[number], etag?: string) => {
    const url = new URL(`http://localhost${list.path}`);
    const request = new Request(url, { headers: etag ? { "If-None-Match": etag } : {} });
    return list.handler(request, env, { userId: "u1", email: "u1@example.com" } as unknown as Session, url) as Promise<Response>;
  };
  return { sqlite, get };
}

describe.each(LISTS)("$name list", list => {
  it("answers 304 until something in it changes", async () => {
    const t = setup(20);
    const first = await t.get(list);
    const etag = first.headers.get("ETag")!;
    expect(first.status).toBe(200);
    expect(first.headers.get("Cache-Control")).toBe("private, no-cache");
    const again = await t.get(list, etag);
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
    // The edge may add or drop the weak mark.
    expect((await t.get(list, etag.replace("W/", ""))).status).toBe(304);
    t.sqlite.exec(list.change);
    const changed = await t.get(list, etag);
    expect(changed.status).toBe(200);
    expect(await changed.text()).toContain("Renamed");
  });
});
