import { bindings, defineConfig, exports, triggers } from "cf/config";

// D1 migrations for `DB` live in ./migrations (the `cf d1 migrations apply`
// default `--dir`). Apply them with `pnpm migrate` (local) or
// `node scripts/migrate.mjs remote` from the repo root.

export default defineConfig({
	accountId: "d843ae90cab33e54f4d284bc65d2fd6a",
	worker: {
		name: "annex-api",
		compatibilityDate: "2026-02-24",
		compatibilityFlags: [
			"nodejs_compat",
		],
		// The site and the API in one worker. Local dev runs src/index.ts (the API
		// alone) instead, because Vite serves the site there.
		entrypoint: "src/worker.ts",
		workersDev: false,
		domains: [
			"docs.cubityfir.st",
		],
		triggers: [
			// Cloudflare-for-SaaS catch-all, on the DEDICATED `yourannex.com` zone.
			// Customer custom domains (their.domain -> publish.yourannex.com) arrive
			// as custom hostnames on that zone; this `*/*` route hands them to this
			// worker in host-mode. Required - without it, custom hostnames hit the
			// originless fallback origin and return 522. The zone is dedicated to
			// SaaS routing (nothing else lives on it), so `*/*` can't shadow our own
			// hosts. See memories/Custom-Domains.md.
			triggers.fetch({
				pattern: "*/*",
				zone: "yourannex.com",
			}),
			// Daily retention: old doc revisions, expired recycle-bin entries,
			// stale graphs and dead sessions (see scheduled() in src/index.ts).
			triggers.scheduled({
				schedule: "0 4 * * *",
			}),
			// Hourly deletion sync: accounts deleted on auth.cubityfir.st have their
			// Annex data removed (owned sites/orgs are kept for an operator). The
			// schedule string must match DELETION_SYNC_CRON in src/lib/identityDeletions.ts.
			triggers.scheduled({
				schedule: "23 * * * *",
			}),
		],
		// Replaces the Wrangler `[[migrations]]` history (tag "v1",
		// new_classes = ["DocCollabRoom"]). DocCollabRoom was created with
		// `new_classes`, so its live namespace is KV-backed - it MUST stay
		// "legacy-kv" (the namespace reports use_sqlite = false; "sqlite" is only
		// valid for brand-new namespaces).
		exports: {
			DocCollabRoom: exports.durableObject({ storage: "legacy-kv" }),
		},
		env: {
			// Cloudflare for SaaS custom domains (see memories/Custom-Domains.md).
			// These live on the DEDICATED `yourannex.com` zone, kept separate from
			// cubityfir.st so the SaaS `*/*` catch-all route can't shadow our own
			// hosts (it once hijacked i.cubityfir.st). CUSTOM_DOMAIN_CNAME_TARGET is
			// the proxied hostname customers CNAME their domain to; CF_ZONE_ID is the
			// yourannex.com zone id. When CF_ZONE_ID or CF_API_TOKEN is unset, the
			// custom-domain endpoints report "not configured" and never call
			// Cloudflare.
			CUSTOM_DOMAIN_CNAME_TARGET: bindings.text("publish.yourannex.com"),
			CF_ZONE_ID: bindings.text("397deb54a68d306201a295d1793fe84c"),
			// Direct-from-R2 presigned video streaming (see lib/r2Presign.ts). The
			// bucket name matches the ASSETS R2 binding below. R2_ACCOUNT_ID is the
			// CF account id; R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY are secrets
			// (an R2 API token with Object Read for cubedocs-assets). When any of
			// the four is unset, video falls back to the in-Worker token streaming
			// route.
			R2_BUCKET_NAME: bindings.text("cubedocs-assets"),
			R2_ACCOUNT_ID: bindings.text("d843ae90cab33e54f4d284bc65d2fd6a"),
			// Sign in with auth.cubityfir.st (src/routes/auth.ts). Annex is a
			// first-party OIDC client with scopes `openid profile email roles groups`,
			// redirect URI APP_ORIGIN/api/auth/callback and post-logout redirect
			// URI APP_ORIGIN, no trailing slash - the provider matches byte for byte
			// (override with OIDC_REDIRECT_URI /
			// OIDC_POST_LOGOUT_REDIRECT_URI). OIDC_CLIENT_ID must be the id the
			// client was registered with; OIDC_CLIENT_SECRET is a secret. Local dev overrides all of these in
			// .dev.vars (see .dev.vars.example).
			OIDC_ISSUER: bindings.text("https://auth.cubityfir.st"),
			// Registered via auth.cubityfir.st/oauth/register (not a secret).
			OIDC_CLIENT_ID: bindings.text("oidc_bbb06364a4971eb2f9faf31b"),
			APP_ORIGIN: bindings.text("https://docs.cubityfir.st"),
			// Stripe price id for the Annex Ink supporter tier ($5/mo recurring).
			// Not a secret - safe to commit. (Billing moved here from annex-auth.)
			STRIPE_INK_PRICE_ID: bindings.text("price_1TVJk5Rckd4Ls9nPHpnY4tAN"),
			// Identity service RPC (cubityfirst-auth's IdentityService entrypoint):
			// account standing, invite-by-email lookups and the deletion sync.
			IDENTITY: bindings.worker({
				worker: "cubityfirst-auth",
				exportName: "IdentityService",
			}),
			// The identity worker's HTTP surface (default export) for server-side
			// OIDC requests: discovery, JWKS and the token exchange. Required: a
			// Worker's fetch() to auth.cubityfir.st from this same zone goes to the
			// origin (a placeholder record), not to the identity worker. Only the
			// browser redirects to /oauth/authorize and /oauth/logout use the
			// public URL. Requests over a binding carry no CF-Connecting-IP, so all
			// of Annex's token calls share one rate-limit bucket on the provider.
			IDENTITY_OIDC: bindings.worker({
				worker: "cubityfirst-auth",
			}),
			DB: bindings.d1({
				name: "cubedocs-main",
				id: "267490be-7141-4d00-ab23-152742f2f6ef",
			}),
			// Cloudflare Flagship feature flags. Shared with the admin worker.
			// Flags in use:
			//   api              (default on)  - killswitch for the whole /v1 public API surface (v1.ts).
			//   custom-theming   (default off) - per-user gate for custom themes (index.ts).
			//   ai-summaries     (default on)  - killswitch for the OpenAI summarize endpoint (routes/ai.ts).
			//   realtime-collab  (default on)  - killswitch for new collab WS connections (handleCollabUpgrade).
			// NOTE: local dev DOES serve this binding with the real flag state, so a
			// flag flipped in the Flagship dashboard affects local dev too. The
			// per-call code defaults cover a flag that can't be evaluated; with no
			// binding at all, every flag counts as on.
			FLAGS: bindings.flagship({
				id: "08fb610f-b8ed-4a60-afcf-7f5fe6b9f948",
			}),
			ASSETS: bindings.r2({
				name: "cubedocs-assets",
			}),
			// The built SPA (assetsDirectory in wrangler.config.ts).
			SITE_ASSETS: bindings.assets(),
			DOC_COLLAB: bindings.durableObject({
				worker: "annex-api",
				exportName: "DocCollabRoom",
			}),
			// Per-user limiter for the invite-by-email lookup (routed to the
			// identity service's findUserByEmail RPC): caps any single account from
			// scraping the email→user map even when users share an IP (office NAT).
			RATE_LIMITER_INVITE_LOOKUP: bindings.rateLimit({
				namespace: "2001",
				simple: {
					limit: 8,
					period: 60,
				},
			}),
			// Per-API-key limiter for the public /v1 surface, keyed by
			// `apikey:<id>`. Caps abuse / runaway scripts on a single scoped key
			// without touching the interactive JWT routes.
			RATE_LIMITER_API: bindings.rateLimit({
				namespace: "2002",
				simple: {
					limit: 120,
					period: 60,
				},
			}),
			// Per-IP limiter for the public "Report Site" endpoint (routes/public.ts
			// handlePublicReport). Reports are rare, deliberate actions - a human
			// files one or two; anything faster is a script.
			RATE_LIMITER_REPORT: bindings.rateLimit({
				namespace: "2003",
				simple: {
					limit: 3,
					period: 60,
				},
			}),
			// Per-IP limiter for the sign-in navigations (/auth/login and
			// /auth/callback, keyed separately). A person signs in a handful of
			// times a minute at most; the cap is what stops one client spending
			// the identity service's per-client token budget (100/min, shared by
			// every Annex sign-in) and locking everyone else out.
			RATE_LIMITER_SIGNIN: bindings.rateLimit({
				namespace: "2004",
				simple: {
					limit: 20,
					period: 60,
				},
			}),
			// Secrets (set via `npx wrangler secret put <NAME> --name annex-api`;
			// existing secrets are kept across `cf deploy`):
			//   JWT_SECRET            (signs Annex's own session JWTs; Annex-only)
			//   OIDC_CLIENT_SECRET    (the docs client's secret from auth.cubityfir.st;
			//                          prefixed sk_ - never commit or log it)
			//   STRIPE_SECRET_KEY     (sk_test_... or sk_live_... - moved from annex-auth)
			//   STRIPE_WEBHOOK_SECRET (whsec_... for the docs.cubityfir.st/stripe/webhook
			//                          endpoint)
			//   OPENAI_API_KEY        (OpenAI API key for AI summarisation feature)
			//   CF_API_TOKEN          (Cloudflare token scoped to the zone with "SSL and
			//                          Certificates: Edit" - used to create/poll custom hostnames)
			//   R2_ACCESS_KEY_ID      (presigned video streaming, see above)
			//   R2_SECRET_ACCESS_KEY  (presigned video streaming, see above)
		},
	},
});
