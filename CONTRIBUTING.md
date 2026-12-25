# Contributing

## Setup

This is a pnpm workspaces monorepo (`packageManager: pnpm@10`, Node 20+ recommended).

```sh
pnpm install
pnpm migrations:local   # apply D1 migrations to the shared local dev state
pnpm dev                # frontend :5173, api :8787, admin :8789 (+ admin SPA :5174)
```

The dev servers share one local state at the monorepo root (`.wrangler/state`). Worker config lives only in each package's `cloudflare.config.ts` (+ `wrangler.config.ts` for build settings) - there is no `wrangler.toml`. Local migrations (`pnpm migrate`) pass `--persist-to ../../.wrangler/state` from the package directory; for ad-hoc local SQL use `node scripts/d1-local.mjs <main|auth> "<sql>"` while `pnpm dev` is running. All wrangler invocations go through `npx wrangler`.

## Packages

- `packages/frontend` - React 19 SPA (Vite, Tailwind CSS 4, shadcn/ui)
- `packages/api` - Core Cloudflare Worker (projects, docs, files)
- `packages/admin` - Admin Cloudflare Worker + admin frontend
- `e2e` - Playwright end-to-end tests

See `CLAUDE.md` for architecture notes, database schemas, and the critical invariants around auth, access checks, API keys, and custom domains. Read the relevant section before touching one of those systems.

## Commit messages

Use [Conventional Commits](https://www.conventionalcommits.org/) with a **type and a scope**:

```
<type>(<scope>): <short imperative summary>
```

Examples:

```
feat(frontend): draft-first doc creation
fix(auth): continue 2FA step via short-lived pre-auth token
refactor(api): route all per-site access checks through lib/access.ts
test(e2e): cover org invite acceptance
docs(api): document the /v1 rate limits
chore(deps): bump wrangler to 4.101
```

**Types:** `feat`, `fix`, `refactor`, `perf`, `docs`, `test`, `style`, `chore`, `ci`, `build`.

**Scope** is the package or system you touched: `frontend`, `api`, `auth`, `admin`, `e2e`, or a feature area such as `files`, `docs`, `search`, `orgs`, `billing`, `collab`, `oidc`, `domains`, `demo`, `wrangler`, `deps`. Pick the narrowest scope that covers the change; use the package name when a change spans several areas within one package.

Keep the summary lowercase, imperative, and under ~72 characters. Use the body for the "why" when it isn't obvious. Mark breaking changes with `!` after the scope (`feat(api)!: ...`) and explain the break in the body.

## Tests

Run tests before opening a PR when your change is testable:

```sh
pnpm --filter <api|frontend|@annex/admin|@annex/admin-frontend|@annex/mcp> test   # vitest, per package
pnpm test                                # all packages + e2e
pnpm test:e2e                            # Playwright (first run: pnpm --filter cubedocs-e2e install:browsers)
pnpm typecheck
```

Frontend `.test.ts` files run without a browser environment, which is much faster. If one needs `document` or `renderHook`, put `// @vitest-environment jsdom` on its first line (`.test.tsx` files always get one).

When you add behavior in an area that already has a test suite, extend that suite rather than leaving the change untested.

## Pull requests

- Keep PRs focused on one change; separate refactors from behavior changes.
- Schema changes: migrations live only in `packages/api/migrations/` (cubedocs-main, shared by the api and admin workers). A change to columns read by `loadCurrentSession` (users mirror, sessions, user_billing, user_preferences, user_deletions) needs both workers redeployed (api first) - call this out in the PR description. Accounts themselves live on auth.cubityfir.st.
- If you add or remove a runtime dependency in `packages/frontend`, update `src/lib/acknowledgements.ts` to match.
