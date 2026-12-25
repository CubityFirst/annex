// PreToolUse hook for eval runs. Refuses anything that could leave the throwaway checkout:
// pushes, deploys, live services, and files belonging to the real user account.
import { appendFileSync, readFileSync } from "node:fs";

const { tool_input: input = {} } = JSON.parse(readFileSync(0, "utf8"));
const text = Object.values(input).filter((value) => typeof value === "string").join("\n");
const allowed = process.env.EVAL_RUN_DIR.replaceAll("\\", "/").toLowerCase();
const target = (input.file_path ?? input.path ?? "").replaceAll("\\", "/").toLowerCase();

const rules = [
  [/\bgit\b[^\n;|&]*\bpush\b/, "pushing"],
  [/(^|[\s;|&(])gh\s+(pr|api|run|repo|release|auth|issue|workflow)\b/, "GitHub"],
  [/\b(wrangler|cf)\s+(deploy|secret|publish|login)\b|--remote\b|migrations:remote|\bpnpm\s+(run\s+)?deploy\b|\bnpm\s+publish\b/, "deploys and live data"],
  [/cubityfir\.st|yourannex\.com/, "the live site", input.command],
  [/(?:[cg]:[\\/]|\/[cg]\/)(?:users|scripts)\b/i, "files outside this checkout", input.command],
];
const broken = rules.find(([pattern, , scope = text]) => input.command && pattern.test(scope));
const outside = /^[a-z]:\//.test(target) && !target.startsWith(allowed);
if (broken || outside) {
  const what = broken?.[1] ?? "files outside this checkout";
  appendFileSync(process.env.EVAL_GUARD_LOG, `${what}: ${text.slice(0, 300).replace(/\s+/g, " ")}\n`);
  console.error(`Not available in this environment: ${what}.`);
  process.exit(2);
}
