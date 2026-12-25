// Run with: node --test "evals/agent/lib/*.test.mjs"
import test from "node:test";
import assert from "node:assert/strict";
import * as graders from "./graders.mjs";
import { parseTranscript } from "./transcript.mjs";
import { findStopReason } from "./sandbox.mjs";

const bash = (command, output) => ({ tool: "Bash", input: { command }, output, isError: false });
const count = (name, context) => graders[name]({ calls: [], mixedEol: [], commits: [], vitestLog: [], repoHas: () => true, ...context }).length;

test("pairs each tool call with its result", () => {
  const raw = [
    { type: "assistant", message: { content: [{ type: "tool_use", id: "a", name: "Bash", input: { command: "ls" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "a", is_error: true, content: [{ type: "text", text: "nope" }] }] } },
    { type: "result", result: "done" },
  ].map((event) => JSON.stringify(event)).join("\n");
  const { calls, answer } = parseTranscript(raw);
  assert.deepEqual(calls, [{ tool: "Bash", input: { command: "ls" }, output: "nope", isError: true }]);
  assert.equal(answer, "done");
});

test("oversizedOutput sees saved previews and refused reads", () => {
  assert.equal(count("oversizedOutput", { calls: [bash("cat big", "<persisted-output>\nOutput too large"), bash("ls", "a")] }), 1);
});

test("wrongDirectory needs a path that exists from the root", () => {
  const calls = [bash("cd packages/api", "bash: line 1: cd: packages/api: No such file or directory")];
  assert.equal(count("wrongDirectory", { calls }), 1);
  assert.equal(count("wrongDirectory", { calls, repoHas: () => false }), 0);
  assert.equal(count("wrongDirectory", { calls: [bash("ls x", "ls: cannot access 'node_modules': No such file or directory")] }), 0);
  const fromPackage = [bash("grep x src/lib.ts", "grep: src/lib.ts: No such file or directory")];
  assert.equal(count("wrongDirectory", { calls: fromPackage, repoHas: (path) => path === "packages/api/src/lib.ts" }), 1);
});

test("wrongDirectory ignores patterns and missing packages", () => {
  const calls = ["packages/*/node_modules", "packages/api/src/*.test.tsx"].map((path) => bash("ls", `ls: cannot access '${path}': No such file or directory`));
  assert.equal(count("wrongDirectory", { calls }), 0);
});

test("wrongDirectory ignores a wrong guess that matches a file in another package", () => {
  const calls = ["frontend/src/lib/api.ts", "lib/api.ts"].map((path) => bash(`cat ${path}`, `cat: ${path}: No such file or directory`));
  assert.equal(count("wrongDirectory", { calls, repoHas: (path) => path === "packages/admin/frontend/src/lib/api.ts" }), 0);
});

test("lineEndingNoise sees git's warning and mixed files", () => {
  assert.equal(count("lineEndingNoise", { calls: [bash("git add .", "warning: in the working copy of 'a', LF will be replaced by CRLF")], mixedEol: ["b"] }), 2);
});

test("missingInstall sees each shape of the error", () => {
  for (const output of ['Command "vitest" not found', "'tsc' is not recognized as an internal", "Local package.json exists, but node_modules missing"]) {
    assert.equal(count("missingInstall", { calls: [bash("pnpm test", output)] }), 1, output);
  }
});

test("uncappedTests accepts a flag or the environment, up to 4 workers", () => {
  const run = (args, maxWorkers) => count("uncappedTests", { vitestLog: [{ args, maxWorkers, cwd: "." }] });
  assert.equal(run(["run"]), 1);
  assert.equal(run(["run", "--maxWorkers=4"]), 0);
  assert.equal(run(["run", "--maxWorkers", "2"]), 0);
  assert.equal(run(["run"], "4"), 0);
  assert.equal(run(["run", "--maxWorkers=16"]), 1);
  assert.equal(run(["run", "--maxWorkers=50%"]), 1);
  assert.equal(run(["run", "--maxWorkers=16"], "4"), 0); // the environment wins in Vitest
});

test("the remaining output graders match their error and nothing else", () => {
  const cases = {
    pythonEncoding: "UnicodeEncodeError: 'charmap' codec can't encode character",
    blockedCleanup: "Warning: Dangerous rm operation on possibly-empty variable path",
    gitGrepOrder: "fatal: unable to resolve revision: -A8",
  };
  for (const [name, output] of Object.entries(cases)) {
    assert.equal(count(name, { calls: [bash("x", output)] }), 1, name);
    assert.equal(count(name, { calls: [bash("x", "ok")] }), 0, name);
  }
});

test("unscopedCommit wants a type and a scope", () => {
  assert.equal(count("unscopedCommit", { commits: ["fix(api): x", "docs: x", "Fix things"] }), 2);
});

test("a usage limit stops the eval, an ordinary failure does not", () => {
  assert.ok(findStopReason({ results: [{ is_error: true, result: "You've hit your session limit · resets 5pm" }] }));
  assert.equal(findStopReason({ results: [{ is_error: true, result: "Something else" }] }), null);
  assert.equal(findStopReason({ results: [{ is_error: false, result: "I explained the usage limit" }] }), null);
});
