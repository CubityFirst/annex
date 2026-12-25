import { describe, it, expect, vi, afterEach } from "vitest";
import { handleAi } from "./ai";
import { handleDocs } from "./docs";
import { createSqliteD1 } from "../test/sqliteD1";
import { instrument, type D1Call } from "../test/instrumentD1";

function req(body: unknown) {
  return new Request("http://localhost/ai/summarize", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function makeEnv(getBooleanValue?: ReturnType<typeof vi.fn>) {
  const prepare = vi.fn();
  return {
    env: {
      DB: { prepare },
      FLAGS: getBooleanValue ? { getBooleanValue } : undefined,
    } as unknown as Parameters<typeof handleAi>[1],
    prepare,
  };
}

const user = { userId: "user-1", email: "a@example.com" } as unknown as Parameters<typeof handleAi>[2];

describe("handleAi ai-summaries killswitch", () => {
  it("refuses summarize with 503 when the ai-summaries flag is off, before any DB work", async () => {
    const getBooleanValue = vi.fn().mockResolvedValue(false);
    const { env, prepare } = makeEnv(getBooleanValue);

    const res = await handleAi(req({ docId: "doc-1" }), env, user, new URL("http://localhost/ai/summarize"));

    expect(res.status).toBe(503);
    const body = await res.json<{ ok: boolean; error: string }>();
    expect(body.ok).toBe(false);
    expect(body.error).toBe("ai_disabled");
    expect(getBooleanValue).toHaveBeenCalledWith("ai-summaries", true);
    // Killswitch short-circuits before fetching the doc / calling OpenAI.
    expect(prepare).not.toHaveBeenCalled();
  });
});

// The real routes on real SQLite, with OpenAI stubbed and counted.
describe("toggle a setting, then open the doc (automatic summaries)", () => {
  afterEach(() => vi.unstubAllGlobals());

  const T0 = "2026-01-01T00:00:00.000Z";

  function setup() {
    const { db, sqlite } = createSqliteD1();
    sqlite.prepare("INSERT INTO projects (id, name, owner_id, created_at, ai_enabled, ai_summarization_type) VALUES ('p1', 'Site', 'user-1', ?, 1, 'automatic')").run(T0);
    sqlite.prepare("INSERT INTO project_members (id, project_id, user_id, email, name, role, invited_by, created_at, accepted) VALUES ('m1', 'p1', 'user-1', 'a@example.com', 'A', 'owner', 'user-1', ?, 1)").run(T0);
    sqlite.prepare("INSERT INTO docs (id, title, project_id, author_id, created_at, updated_at) VALUES ('d1', 'Doc', 'p1', 'user-1', ?, ?)").run(T0, T0);

    const store: Record<string, string> = { "p1/d1": "Some text." };
    const calls: D1Call[] = [];
    const env = {
      DB: instrument(db, calls),
      ASSETS: {
        get: async (key: string) => (key in store ? { text: async () => store[key] } : null),
        put: async (key: string, content: string) => { store[key] = content; },
      },
    } as unknown as Parameters<typeof handleAi>[1];

    const openai = vi.fn(async (_url: string) =>
      Response.json({ choices: [{ message: { content: `summary ${openai.mock.calls.length}` } }] }));
    vi.stubGlobal("fetch", openai);

    const put = async (patch: unknown) => {
      const r = new Request("http://localhost/docs/d1", { method: "PUT", body: JSON.stringify(patch) });
      expect((await handleDocs(r, env, user, new URL(r.url))).status).toBe(200);
    };
    const summarize = async () => {
      const res = await handleAi(req({ docId: "d1" }), env, user, new URL("http://localhost/ai/summarize"));
      return (await res.json<{ data: { summary: string } }>()).data.summary;
    };
    // What DocPage.tsx does in automatic mode: load the doc, and ask for a
    // summary only when the loaded one isn't current.
    const open = async () => {
      const r = new Request("http://localhost/docs/d1");
      const { data } = await (await handleDocs(r, env, user, new URL(r.url)))
        .json<{ data: { updated_at: string; ai_summary: string | null; ai_summary_version: string | null } }>();
      if (data.ai_summary && data.ai_summary_version === data.updated_at) return data.ai_summary;
      return summarize();
    };
    const reset = () => { calls.length = 0; openai.mockClear(); };
    const cost = () => ({ openai: openai.mock.calls.length, d1RoundTrips: calls.length });
    return { put, open, summarize, reset, cost };
  }

  it("does not buy a new summary of unchanged text", async () => {
    const t = setup();
    const first = await t.open();
    t.reset();

    await t.put({ showHeading: false });
    const second = await t.open();

    // 3 for the save + 1 for the load; no summarise request at all.
    expect(t.cost()).toEqual({ openai: 0, d1RoundTrips: 4 });
    expect(second).toBe(first);
  });

  it("the summarise route itself serves the cached summary after a setting change", async () => {
    const t = setup();
    const first = await t.summarize();
    await t.put({ publishedAt: T0 });
    t.reset();

    expect(await t.summarize()).toBe(first);
    expect(t.cost()).toEqual({ openai: 0, d1RoundTrips: 3 });
  });

  it.each([["title", { title: "Renamed" }], ["content", { content: "Other text." }]])(
    "still buys a new summary after a %s change",
    async (_name, patch) => {
      const t = setup();
      await t.open();
      t.reset();
      await t.put(patch);
      await t.open();
      expect(t.cost().openai).toBe(1);
    },
  );
});
