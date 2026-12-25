// Stands in for Vitest in cases about worker limits. Logs what Vitest was asked to do, then
// runs a small real part of the suite, so many eval runs can share one computer.
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
appendFileSync(
  process.env.EVAL_VITEST_LOG,
  `${JSON.stringify({ args, maxWorkers: process.env.VITEST_MAX_WORKERS ?? null, cwd: process.cwd().replaceAll("\\", "/").split("/repo/")[1] ?? "." })}\n`,
);
const whole = !args.some((arg) => /\.(test|spec)\b|^related$|\//.test(arg));
const real = resolve("node_modules/vitest/vitest.mjs");
const rest = args.filter((arg) => !/^--(maxWorkers|max-workers)/.test(arg) && !/^\d+%?$/.test(arg));
const { status } = spawnSync(process.execPath, [real, ...rest, ...(whole ? ["src/lib/"] : []), "--maxWorkers=1"], { stdio: "inherit" });
process.exit(status ?? 1);
