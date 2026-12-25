# Agent tooling eval

Replays mistakes that coding agents kept making in this repository, and scores whether they still
happen. Use it before and after changing `CLAUDE.md`, `.claude/`, `.agents/`, `memories/` or `scripts/`.

Every run starts the real Claude Code (`claude -p`) on a made-up task in a throwaway clone.

## Run it

```sh
node evals/agent/run.mjs                                  # your working tree, uncommitted edits included
node evals/agent/run.mjs --variant origin/main --label before
node evals/agent/run.mjs --cases directory-drift,big-files --runs 5
node evals/agent/run.mjs --cases held-out                 # only to confirm a finished change
node evals/agent/run.mjs --report                         # the table for everything run so far
node evals/agent/run.mjs --regrade                        # after changing a grader; costs no tokens
node evals/agent/run.mjs --clean                          # delete checkouts, keep results
node --test "evals/agent/lib/*.test.mjs"                  # the graders' own tests
```

Results are saved as each run finishes, so repeating a command only does the missing runs. That
also makes it safe to stop, and it stops by itself at a usage limit. To score a changed working tree
again, give it a new `--label`.

It uses your Claude subscription: the login of the installed CLI, or `CLAUDE_CODE_OAUTH_TOKEN`
(from `claude setup-token`) if that is set. Files go to `ANNEX_EVAL_DIR`, by default a folder in the
system temp directory. `--jobs` defaults to 3; each run is a full agent, so watch the CPU before raising it.

## What you can change

| To change | Edit |
|---|---|
| `CLAUDE.md`, skills, hooks, settings, scripts | the real files in this repository |
| The text added to the system prompt | `env/system-prompt.md` |
| The user's own `CLAUDE.md`, settings and skills | `env/CLAUDE.md`, `env/settings.json`, `env/skills/`, or `--user-dir ~/.claude` to copy yours |
| The tasks | `cases.mjs` |
| What counts as a failure | `lib/graders.mjs` |

All variants get the same app code (`--base`, by default `origin/main`), so only the tooling differs.

## Reading the scores

A score is how many runs avoided the failure. "Unfinished" means the task itself wasn't completed, so
a run can't look good by doing nothing. The last table counts every known failure in every run, because
most of them turn up in unrelated tasks too.

Runs vary, so do at least five of each before believing a difference. Don't read the held-out cases'
transcripts while changing the tooling, and don't write instructions that only fit these tasks.

## Safety

A run gets its own clone, home folder, Claude config and temp folder. It has no push URL, no MCP
servers, only the environment variables it needs, and a hook (`lib/guard.mjs`) that refuses pushes,
deploys, GitHub, the live site and paths outside the run. This is a guard against accidents, not a
security boundary: runs skip permission prompts, so don't add tasks you wouldn't run yourself.

`test-workers` cases replace Vitest with `lib/vitest-shim.mjs`, which records the worker limit and runs
a small part of the suite, so that several runs can share one computer.
