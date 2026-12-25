#!/usr/bin/env node
// Replays common agent failures against a chosen version of the project's agent tooling.
//   node evals/agent/run.mjs --variant worktree --runs 5
// See evals/agent/README.md.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { cases } from "./cases.mjs";
import { groupOf, report } from "./lib/report.mjs";
import { buildSeed, regrade, runCase, runId } from "./lib/sandbox.mjs";

const { values: options } = parseArgs({
  options: {
    variant: { type: "string", default: "worktree" }, // "worktree" or a git ref
    label: { type: "string" },
    base: { type: "string", default: "origin/main" }, // app code, the same for every variant
    cases: { type: "string", default: "tuned" }, // tuned, held-out, regression, all, or ids separated by commas
    runs: { type: "string", default: "3" },
    jobs: { type: "string", default: "3" },
    model: { type: "string", default: "claude-opus-5-6" },
    effort: { type: "string", default: "high" },
    work: { type: "string", default: process.env.ANNEX_EVAL_DIR ?? join(tmpdir(), "annex-evals") },
    "user-dir": { type: "string" }, // copies CLAUDE.md and skills/ from here instead of env/
    timeout: { type: "string", default: "480" },
    keep: { type: "boolean", default: false },
    report: { type: "boolean", default: false },
    regrade: { type: "boolean", default: false }, // score saved transcripts again after changing a grader
    clean: { type: "boolean", default: false },
  },
});

const work = resolve(options.work);
const label = options.label ?? options.variant;
const resultsPath = join(work, "results.jsonl");
const load = () => (existsSync(resultsPath) ? readFileSync(resultsPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);

if (options.clean) {
  for (const name of ["runs", "seeds", "pnpm-store"]) rmSync(join(work, name), { recursive: true, force: true, maxRetries: 5 });
  process.exit();
}
if (options.regrade) writeFileSync(resultsPath, load().map((row) => `${JSON.stringify(regrade(work, row, options.base))}\n`).join(""));
if (options.report || options.regrade) {
  console.log(report(cases, load()));
  process.exit();
}

const chosen = cases.filter((item) => ["all", groupOf(item)].includes(options.cases) || options.cases.split(",").includes(item.id));
if (!chosen.length) throw new Error(`No case matches "${options.cases}". Known: ${cases.map(({ id }) => id).join(", ")}`);

mkdirSync(work, { recursive: true });
const seed = buildSeed(work, options.variant, options.base);
// Results are appended as they finish, so running the same command again only does what is missing.
const finished = new Set(load().filter((row) => row.label === label && !row.trouble).map((row) => `${row.case}#${row.run}`));
const queue = [];
for (let run = 1; run <= Number(options.runs); run++) for (const testCase of chosen) if (!finished.has(`${testCase.id}#${run}`)) queue.push({ testCase, run });
console.log(`${label}: ${queue.length} runs to do, ${options.jobs} at a time`);

let stop = null;
async function worker() {
  while (queue.length && !stop) {
    const { testCase, run } = queue.shift();
    const id = runId(label, testCase.id, run);
    let row;
    try {
      row = await runCase({
        work, seed, testCase, id, model: options.model, effort: options.effort,
        userDir: options["user-dir"] && resolve(options["user-dir"]), timeoutMs: Number(options.timeout) * 1000, keep: options.keep,
      });
    } catch (error) {
      row = { trouble: String(error.message ?? error).slice(0, 300) };
      if (/login/i.test(row.trouble)) row.stop = row.trouble;
    }
    if (row.stop) {
      stop ??= row.stop;
      return;
    }
    appendFileSync(resultsPath, `${JSON.stringify({ label, case: testCase.id, run, model: options.model, ...row })}\n`);
    const verdict = row.trouble ? `error: ${row.trouble}` : `${row.failures.length ? "FAILED" : "ok"}${row.done ? "" : " (task not finished)"}`;
    console.log(`${id}: ${verdict}, ${row.calls ?? 0} tool calls, ${row.seconds ?? 0}s${row.failures?.length ? `\n    ${row.failures.slice(0, 2).join("\n    ")}` : ""}${row.guard?.length ? `\n    guard: ${row.guard[0]}` : ""}`);
  }
}
await Promise.all(Array.from({ length: Number(options.jobs) }, worker));
console.log(`\n${report(cases, load())}`);
if (stop) {
  console.error(`\nStopped early: ${stop}\nRun the same command again later to finish the rest.`);
  process.exitCode = 3;
}
