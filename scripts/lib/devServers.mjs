// Which running processes are dev servers started from `root`?
//
// Matches command lines, so it must be strict: tests, builds, deploys and agent shells run
// from the same checkout and must never be picked up. esbuild is left out on purpose - it
// exits with its parent, and vitest uses it too.
const DEV_SERVER = [
  /[\\/]workerd(\.exe)?"?\s+serve\b/,
  /[\\/]wrangler[\\/](bin|wrangler-dist)[\\/][\w.-]+"?\s+dev\b/,
  /[\\/]vite[\\/]bin[\\/]vite\.js(?!"?\s+(build|preview|optimize)\b)/,
];

const norm = (p) => p.replace(/[\\/]+/g, "/").toLowerCase();

/**
 * @param {{pid: number, cmd: string}[]} processes
 * @param {string} root absolute path of the checkout
 * @param {string[]} worktrees absolute paths of every worktree; ones nested inside `root`
 *   (e.g. .claude/worktrees/x) belong to someone else and are skipped
 */
export function selectDevServers(processes, root, worktrees) {
  const own = norm(root) + "/";
  const nested = worktrees.map((w) => norm(w) + "/").filter((w) => w !== own && w.startsWith(own));
  return processes.filter(({ cmd }) => {
    const c = norm(cmd);
    return c.includes(own) && !nested.some((w) => c.includes(w)) && DEV_SERVER.some((re) => re.test(cmd));
  });
}
