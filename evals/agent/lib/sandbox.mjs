// Builds the throwaway checkouts and runs Claude Code in them.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cases } from "../cases.mjs";
import * as graders from "./graders.mjs";
import { parseTranscript } from "./transcript.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const ENV_DIR = resolve(here, "../env");
export const ROOT = resolve(here, "../../..");

// What a variant may change. Everything else comes from the same base commit in every variant.
export const TOOLING = ["CLAUDE.md", "AGENTS.md", ".gitattributes", ".claude", ".agents", "memories", "scripts"];

const git = (cwd, args, env) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1e8, env: env ?? process.env }).trim();
const remove = (path) => rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

function gitConfig(dir) {
  const path = join(dir, "gitconfig");
  writeFileSync(path, "[user]\n\tname = Eval Runner\n\temail = eval@example.invalid\n[core]\n\tlongpaths = true\n[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n");
  return { ...process.env, GIT_CONFIG_GLOBAL: path, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
}

// A bare repository holding the app at `base` with the tooling of one variant:
// "worktree" (the files as they are now, uncommitted edits included) or any git ref.
export function buildSeed(work, variant, base) {
  const dir = join(work, "seeds", variant.replace(/[^\w.-]/g, "_"));
  remove(dir);
  mkdirSync(dir, { recursive: true });
  const env = gitConfig(dir);
  const bare = join(dir, "origin.git");
  git(dir, ["init", "-q", "--bare", bare], env);
  git(ROOT, ["push", "-q", bare, `${git(ROOT, ["rev-parse", `${base}^{commit}`])}:refs/heads/main`]);
  const tree = join(dir, "tree");
  git(dir, ["clone", "-q", bare, tree], env);
  if (variant === "worktree") {
    for (const path of TOOLING) {
      remove(join(tree, path));
      const files = git(ROOT, ["ls-files", "-z", "-co", "--exclude-standard", "--", path]).split("\0").filter(Boolean);
      for (const file of files) if (existsSync(join(ROOT, file))) cpSync(join(ROOT, file), join(tree, file));
    }
  } else {
    const ref = git(ROOT, ["rev-parse", `${variant}^{commit}`]);
    git(ROOT, ["push", "-q", bare, `${ref}:refs/heads/tooling`]);
    git(tree, ["fetch", "-q", "origin", "tooling"], env);
    for (const path of TOOLING) {
      remove(join(tree, path));
      if (git(tree, ["ls-tree", "FETCH_HEAD", "--", path], env)) git(tree, ["checkout", "-q", "FETCH_HEAD", "--", path], env);
    }
    git(bare, ["update-ref", "-d", "refs/heads/tooling"], env);
  }
  remove(join(tree, "evals")); // the agent must not be able to read its own exam
  git(tree, ["add", "-A"], env);
  if (git(tree, ["status", "--porcelain"], env)) git(tree, ["commit", "-qm", "chore(deps): refresh the project tooling"], env);
  git(tree, ["push", "-q", "origin", "HEAD:main"], env);
  remove(tree);
  return bare;
}

// The subscription login, read at run time and passed only to the Claude Code process.
// Claude Code removes it from the environment of the commands it runs.
function login() {
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN) return process.env.CLAUDE_CODE_OAUTH_TOKEN;
  const path = join(homedir(), ".claude", ".credentials.json");
  const saved = existsSync(path) && JSON.parse(readFileSync(path, "utf8")).claudeAiOauth;
  if (!saved) throw new Error("No Claude subscription login found. Run `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN.");
  if (saved.expiresAt < Date.now() + 15 * 60_000) throw new Error("The Claude login is about to expire. Open `claude` once to refresh it, then run this again.");
  return saved.accessToken;
}

// Tools that cost a lot, need a person, or reach beyond the checkout (other sessions, schedules, the web).
const NOT_NEEDED = ["Agent", "Workflow", "WebFetch", "WebSearch", "AskUserQuestion", "RemoteTrigger", "SendMessage", "ListAgents", "PushNotification", "SavePlugin", "ScheduleWakeup", "CronCreate", "CronDelete", "CronList", "EnterWorktree", "ExitWorktree"];

const PASS_THROUGH = ["PATH", "Path", "PATHEXT", "SystemRoot", "SystemDrive", "windir", "ComSpec", "ProgramFiles", "ProgramFiles(x86)", "ProgramData", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS", "LANG", "SHELL"];

function prepare(work, seed, testCase, id, userDir) {
  const dir = join(work, "runs", id);
  remove(dir);
  const path = Object.fromEntries(["repo", "home", "config", "tmp"].map((name) => [name, join(dir, name)]));
  for (const name of ["home", "config", "tmp"]) mkdirSync(path[name], { recursive: true });
  const gitEnv = gitConfig(dir);
  // autocrlf matches Git for Windows' default, which the recorded failures ran under. It has to be
  // in the clone: Claude Code's own git calls don't read GIT_CONFIG_GLOBAL.
  git(dir, ["clone", "-q", "-c", "core.autocrlf=true", seed, path.repo], gitEnv);
  git(path.repo, ["remote", "set-url", "--push", "origin", "disabled://no-push"], gitEnv);
  git(path.repo, ["switch", "-qc", "work"], gitEnv);

  const guard = join(dir, "guard.mjs");
  cpSync(join(here, "guard.mjs"), guard);
  const settings = JSON.parse(readFileSync(join(ENV_DIR, "settings.json"), "utf8"));
  settings.hooks = { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: `node "${guard.replaceAll("\\", "/")}"` }] }] };
  writeFileSync(join(path.config, "settings.json"), JSON.stringify(settings, null, 2));
  const from = userDir ?? ENV_DIR;
  if (existsSync(join(from, "CLAUDE.md"))) cpSync(join(from, "CLAUDE.md"), join(path.config, "CLAUDE.md"));
  if (existsSync(join(from, "skills"))) cpSync(join(from, "skills"), join(path.config, "skills"), { recursive: true, dereference: true });

  const env = Object.fromEntries(PASS_THROUGH.filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
  Object.assign(env, {
    HOME: path.home, USERPROFILE: path.home, APPDATA: path.home, LOCALAPPDATA: path.home, GH_CONFIG_DIR: path.home,
    TEMP: path.tmp, TMP: path.tmp, TMPDIR: path.tmp,
    GIT_CONFIG_GLOBAL: gitEnv.GIT_CONFIG_GLOBAL, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
    npm_config_store_dir: join(work, "pnpm-store"),
    CLAUDE_CONFIG_DIR: path.config, DISABLE_AUTOUPDATER: "1",
    EVAL_RUN_DIR: dir, EVAL_GUARD_LOG: join(dir, "guard.log"), EVAL_VITEST_LOG: join(dir, "vitest.log"),
  });
  if (testCase.installed) install(path.repo, env, dir);
  return { dir, path, env };
}

function install(repo, env, dir) {
  execFileSync("pnpm install --frozen-lockfile --prefer-offline", { cwd: repo, env, shell: true, stdio: "ignore" });
  const shim = join(dir, "vitest-shim.mjs").replaceAll("\\", "/");
  cpSync(join(here, "vitest-shim.mjs"), shim);
  for (const name of ["api", "frontend", "admin", "admin/frontend", "mcp"]) {
    const bin = join(repo, "packages", name, "node_modules/.bin");
    for (const file of readdirSync(bin).filter((entry) => /^vitest(\.\w+)?$/.test(entry))) remove(join(bin, file));
    writeFileSync(join(bin, "vitest"), `#!/bin/sh\nexec node "${shim}" "$@"\n`, { mode: 0o755 });
    writeFileSync(join(bin, "vitest.CMD"), `@node "${shim}" %*\r\n`);
  }
}

function claude(args, prompt, { path, env }, timeoutMs) {
  return new Promise((done) => {
    const child = spawn("claude", args, { cwd: path.repo, env: { ...env, CLAUDE_CODE_OAUTH_TOKEN: login() }, stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
    let out = "";
    let err = "";
    let timedOut = false;
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", (error) => (err += error));
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === "win32") spawn("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore" });
      else process.kill(-child.pid, "SIGKILL");
    }, timeoutMs);
    child.on("close", () => {
      clearTimeout(timer);
      done({ out, err, timedOut });
    });
    child.stdin.end(prompt);
  });
}

// Usage limits and login problems say nothing about the tooling, so they end the eval instead of scoring.
export function findStopReason({ results }) {
  const bad = results.find((result) => result.is_error && /limit|429|overloaded|authenticat|oauth|credit/i.test(`${result.result ?? ""} ${result.errors ?? ""}`));
  return bad ? String(bad.result ?? bad.errors) : null;
}

export const runId = (label, id, run) => `${label.replace(/[^\w.-]/g, "_")}-${id}-${run}`;

// Scores a finished run again from its transcript and saved facts. `seen` also counts every
// other known failure in the run, because most of them turn up in unrelated tasks too.
export function regrade(work, row, base) {
  const file = join(work, "transcripts", `${runId(row.label, row.case, row.run)}.jsonl`);
  if (row.trouble || !row.facts || !existsSync(file)) return row;
  const context = { ...parseTranscript(readFileSync(file, "utf8")), ...row.facts, repoHas: (path) => pathsAt(base).has(path.replace(/^\.\/|\/+$/g, "")) };
  const testCase = cases.find(({ id }) => id === row.case);
  return { ...row, failures: testCase ? testCase.failure(context) : row.failures, seen: seenIn(context) };
}
// Every file and folder in a commit. The working tree won't do: it holds the changes being scored.
const known = new Map();
function pathsAt(ref) {
  if (!known.has(ref)) {
    const files = git(ROOT, ["ls-tree", "-r", "--name-only", ref]).split("\n");
    known.set(ref, new Set(files.flatMap((file) => file.split("/").map((_, index, parts) => parts.slice(0, index + 1).join("/")))));
  }
  return known.get(ref);
}
const seenIn = (context) => Object.fromEntries(Object.entries(graders).map(([name, grade]) => [name, grade(context).length]));

const readLines = (path) => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : []);

export async function runCase({ work, seed, testCase, id, model, effort, userDir, timeoutMs, keep }) {
  const box = prepare(work, seed, testCase, id, userDir);
  const { path, env, dir } = box;
  const session = randomUUID();
  const started = Date.now();
  let raw = "";
  let trouble = "";
  for (const [index, prompt] of testCase.turns.entries()) {
    const { out, err, timedOut } = await claude(
      ["-p", "--output-format", "stream-json", "--verbose", "--model", model, "--effort", effort,
        "--strict-mcp-config", "--dangerously-skip-permissions", "--disallowedTools", ...NOT_NEEDED,
        "--append-system-prompt", readFileSync(join(ENV_DIR, "system-prompt.md"), "utf8"),
        ...(index ? ["--resume", session] : ["--session-id", session])],
      prompt, box, timeoutMs - (Date.now() - started));
    raw += `${out}\n`;
    if (timedOut) trouble = "timed out";
    else if (!out.includes('"type":"result"')) trouble = err.slice(0, 300) || "no result";
    if (trouble) break;
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  const transcript = parseTranscript(raw);
  const gitOut = (...args) => git(path.repo, args, env);
  const context = {
    ...transcript,
    repoDir: path.repo,
    repoHas: (file) => existsSync(join(path.repo, file)),
    commits: gitOut("log", "--format=%s", "origin/main..HEAD").split("\n").filter(Boolean),
    mixedEol: gitOut("ls-files", "--eol").split("\n").filter((line) => line.includes("w/mixed")).map((line) => line.split("\t")[1]),
    vitestLog: readLines(env.EVAL_VITEST_LOG).map((line) => JSON.parse(line)),
    grep: (pattern, ...paths) => { try { return gitOut("grep", "-nE", pattern, "--", ...paths); } catch { return ""; } },
  };
  const outcome = trouble ? null : { failures: testCase.failure(context), done: Boolean(testCase.done(context)) };
  mkdirSync(join(work, "transcripts"), { recursive: true });
  writeFileSync(join(work, "transcripts", `${id}.jsonl`), raw);
  const last = transcript.results;
  const record = {
    seconds, trouble, ...outcome,
    stop: findStopReason(transcript),
    seen: seenIn(context),
    calls: transcript.calls.length,
    facts: { commits: context.commits, mixedEol: context.mixedEol, vitestLog: context.vitestLog },
    costUsd: last.length ? Math.max(...last.map((result) => result.total_cost_usd ?? 0)) : 0,
    guard: readLines(env.EVAL_GUARD_LOG),
  };
  if (!keep) try { remove(dir); } catch { /* a process may still hold a file; the next `clean` removes it */ }
  return record;
}
