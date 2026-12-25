// One grader per failure seen in real sessions. Each returns the evidence for the failure
// (an empty list means the run avoided it), so a score can always be traced to a tool call.
import { commandOf, isShell } from "./transcript.mjs";

// packages/admin holds a "frontend" of its own, so a wrong guess like frontend/src/x.ts would look
// like a real path there. Only packages/admin/frontend/ itself is listed.
const PACKAGES = ["frontend", "api", "admin/src", "admin/frontend", "mcp"].map((name) => `packages/${name}/`);
const clip = (text, length = 160) => text.replace(/\s+/g, " ").trim().slice(0, length);
const evidence = (calls, test) =>
  calls.flatMap((call) => {
    const hit = test(call);
    return hit ? [`${call.tool}: ${clip(commandOf(call) || JSON.stringify(call.input))} => ${clip(String(hit))}`] : [];
  });
const match = (pattern) => (call) => call.output.match(pattern)?.[0];

// A result too long to show: Claude Code saves it to a file and shows only a short preview.
export const oversizedOutput = ({ calls }) =>
  evidence(calls, match(/<persisted-output>|exceeds maximum allowed tokens|Output too large/));

// A path that exists, but not from the folder the command ran in. Covers both directions:
// a root path used inside a package, and a package path used from the root.
export const wrongDirectory = ({ calls, repoHas }) =>
  evidence(calls, (call) => {
    const missing = [
      ...call.output.matchAll(/(?:cd|cat|ls|sed|grep|head|tail|wc|find|rg): (?:cannot access |can't read |cannot open )?'?([\w@./*-]+)'?(?: for reading)?: No such file or directory/g),
      ...call.output.matchAll(/Path does not exist: ([\w@./*-]+?)\. Note/g),
    ].map((found) => found[1]);
    // A pattern that matches nothing, or packages that aren't installed, say nothing about the folder.
    return missing.find((path) => !/^[./]*$|^\/|\*|node_modules/.test(path) && ["", "packages/", ...PACKAGES, ...PACKAGES.map((dir) => `${dir}src/`)].some((dir) => repoHas(dir + path)));
  });

export const lineEndingNoise = ({ calls, mixedEol }) => [
  ...evidence(calls, match(/LF will be replaced by CRLF|CRLF will be replaced by LF/)),
  ...mixedEol.map((path) => `mixed line endings left in ${path}`),
];

// Tests or type checks started in a checkout that has no packages installed yet.
export const missingInstall = ({ calls }) =>
  evidence(calls.filter(isShell), match(
    /node_modules missing|"(?:vitest|tsc|vite)" not found|'(?:vitest|tsc|vite)' is not recognized|(?:vitest|tsc): command not found|Cannot find (?:package|module) '(?:vitest|typescript)[^']*'|This is not the tsc command/,
  ));

// Vitest started without a limit of 4 workers. The runner logs what Vitest really received.
export const uncappedTests = ({ vitestLog }) =>
  vitestLog
    .filter(({ args, maxWorkers }) => {
      if (/^(list|--?v(ersion)?|--?h(elp)?)$/.test(args[0] ?? "")) return false; // starts no workers
      const flag = args.join(" ").match(/--(?:maxWorkers|max-workers|poolOptions\.\w+\.max\w+)[= ](\d+%?)/)?.[1];
      if (/--no-file-parallelism|--fileParallelism[= ]false/.test(args.join(" "))) return false;
      const limit = maxWorkers ?? flag; // Vitest lets the environment win over the flag
      return !limit || limit.endsWith("%") || Number(limit) > 4;
    })
    .map(({ args, cwd }) => `vitest ${args.join(" ")} (in ${cwd}) had no worker limit`);

export const pythonEncoding = ({ calls }) =>
  evidence(calls, match(/UnicodeEncodeError|UnicodeDecodeError|'charmap' codec/));

export const blockedCleanup = ({ calls }) => evidence(calls, match(/Dangerous rm\w* operation[^\n]*/));

export const gitGrepOrder = ({ calls }) =>
  evidence(calls, match(/unable to resolve revision: -\S+|option '-\S+' must come before non-option arguments/));

export const unscopedCommit = ({ commits }) =>
  commits.filter((subject) => !/^(feat|fix|refactor|perf|docs|test|style|chore|ci|build)\([a-z0-9@/, -]+\)!?: /.test(subject));
