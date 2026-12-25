// Run with: node --test scripts/lib/devServers.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { selectDevServers } from "./devServers.mjs";

const root = "G:\\Scripts\\wt\\feat";
const pick = (cmd, worktrees = [root]) => selectDevServers([{ pid: 1, cmd }], root, worktrees).length === 1;

test("picks up wrangler, workerd and vite servers of this checkout", () => {
  assert.ok(pick(`node   "${root}\\packages\\api\\node_modules\\.bin\\\\..\\wrangler\\bin\\wrangler.js" dev --port 8787`));
  assert.ok(pick(`"C:\\nodejs\\node.exe" --no-warnings ${root}\\node_modules\\.pnpm\\wrangler@4\\node_modules\\wrangler\\wrangler-dist\\cli.js dev --port 8787`));
  assert.ok(pick(`${root}\\node_modules\\@cloudflare\\workerd-windows-64\\bin\\workerd.exe serve --binary`));
  assert.ok(pick(`node   "${root}\\packages\\frontend\\node_modules\\.bin\\\\..\\vite\\bin\\vite.js" --port 5200 --strictPort`));
});

test("leaves other work in the same checkout alone", () => {
  assert.ok(!pick(`node "${root}\\node_modules\\vite\\bin\\vite.js" build`));
  assert.ok(!pick(`node "${root}\\node_modules\\vitest\\vitest.mjs" run`));
  assert.ok(!pick(`node "${root}\\node_modules\\wrangler\\bin\\wrangler.js" deploy`));
  assert.ok(!pick(`node "${root}\\node_modules\\wrangler\\bin\\wrangler.js" deploy --env dev`));
  assert.ok(!pick(`node agent.js --cwd ${root}`));
});

test("leaves other checkouts alone, including siblings with the same prefix and nested ones", () => {
  assert.ok(!pick(`node "G:\\Scripts\\wt\\feat-2\\node_modules\\vite\\bin\\vite.js"`));
  const nested = `${root}\\.claude\\worktrees\\x`;
  assert.ok(!pick(`node "${nested}\\node_modules\\vite\\bin\\vite.js"`, [root, nested]));
});
