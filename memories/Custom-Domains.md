# Custom Domains (Cloudflare for SaaS)

Lets a site owner map their **own domain** (e.g. `docs.acme.com`) to their published site. We register it as a Cloudflare **custom hostname** on our zone; Cloudflare issues + auto-renews a DV cert and routes the host to `annex-api`, which serves the site at **clean root URLs**. Same feature as the vanity slug - both gated by `ProjectFeatures.CUSTOM_LINK` (bit 1).

## Schema (API DB)

`0055_add_custom_domains.sql` → `project_custom_domains`:
- `project_id` TEXT **PRIMARY KEY** → `projects(id) ON DELETE CASCADE` (one domain per site)
- `hostname` TEXT **UNIQUE** (a host points at exactly one site)
- `cf_hostname_id` - Cloudflare custom_hostname id
- `status` - app-facing `pending | active | error` (from `deriveStatus`)
- `hostname_status`, `ssl_status` - raw CF DCV + cert statuses (cached)
- `dns_records` - JSON array of `{ type, name, value, note }` the customer must add
- `verification_errors` - JSON array of human strings
- `created_at`, `updated_at`

The row caches CF state so the settings UI renders without hitting CF on every load; `POST /domain/refresh` re-polls and re-caches.

## Key files

- `packages/api/src/lib/customDomains.ts` - Cloudflare API client (`cfCreateCustomHostname`/`cfGetCustomHostname`/`cfDeleteCustomHostname`) + **pure helpers** `isValidHostname`, `isReservedHostname` (blocks our app/platform zones - `cubityfir.st`, `workers.dev`, `pages.dev`, `localhost`, `.local`, `.internal` - plus the SaaS-zone apex derived from the CNAME target), `normalizeHostname`, `deriveDnsRecords`, `deriveStatus` (CF hostname status `blocked`/`moved`/`deleted` → `error`, with a human explanation appended by `collectVerificationErrors`), `customDomainsConfigured`, `releaseCustomDomain(env, projectId)` (best-effort CF-hostname deregistration before a site delete - leaves the row to cascade), and `removeCustomDomain(env, projectId)` (standalone unmap: CF deregister best-effort + drop the row itself, returns the hostname; used by the admin remove-domain control). Tests: `customDomains.test.ts`.
- `packages/api/src/routes/customDomains.ts` - `handleCustomDomain` for `/projects/:id/domain` (GET/PUT/DELETE) + `/projects/:id/domain/refresh` (POST). Gates: caller **admin+** (effective role via `resolveRole`) **and** site has `CUSTOM_LINK` flag. **GET lazily re-polls Cloudflare** when the mapping is non-active and the cached row is >60s old (best-effort: a CF failure serves the cache), so the status advances while the settings page polls. **POST /refresh is throttled** (a refresh within 15s of the last update returns the cache without a CF call). PUT validates the hostname (`isValidHostname` + `isReservedHostname`), treats **re-submitting the already-mapped hostname as a refresh** (re-creating it at CF would just conflict), and on a host change **creates the new CF hostname first, then retires the old one** - so a create failure leaves the old mapping serving. A `UNIQUE(hostname)` insert race (another site claimed the host between pre-check and insert) is caught → the just-created CF hostname is released and a friendly 409 returned. CF creates use SSL method `txt`, type `dv`.
- `packages/api/src/index.ts` - route wired before the generic `/projects` handler; `Env` gains `CF_API_TOKEN?`, `CF_ZONE_ID?`, `CUSTOM_DOMAIN_CNAME_TARGET?`.
- `packages/api/src/routes/public.ts` - `GET /public/site-by-host?host=` resolves a mapped host → `{ projectId, vanitySlug, name, homeDocId }` (published sites only; response carries `Cache-Control: max-age=60`). `GET /public/docs/:project/:docId` LEFT JOINs `project_custom_domains` and returns `project.custom_domain` (the hostname when **active**, else null) so the frontend worker can emit canonical URLs. `GET /public/projects/:id?open=home` answers with the home doc's `/public/docs` payload when the published site has a home doc (else the plain site payload); `PublicDocPage` uses it for every site root, `/s/:site` included.
- `packages/frontend/worker/index.ts` - **host-mode edge serving**: requests on a non-app host (`isAppHost` in `src/lib/appHost.ts`, shared with the SPA) resolve host→site via `site-by-host` (memoized in `caches.default`, 120s) and get (a) per-doc `<title>`/OG/description/canonical injection for `/` (home doc) and `/<docId>` - without this, custom-domain links unfurl as the generic app shell - (b) `robots.txt`, (c) `sitemap.xml` (root + every doc's clean URL, home doc listed only as `/`; built by the exported `buildSitemapXml`). The `/s/:slug/:docId` share-meta path also injects `<link rel="canonical">`: the custom domain when one is active, else the vanity-slug path. Tests: `worker/customHost.test.ts`.
- `packages/frontend/src/lib/siteUrl.ts` - `isCustomDomain()` (via `lib/appHost.ts`), `SiteRouteContext` + `useSiteRoute`, `siteHref(route, slug, docId, anchor?)`, dev `?__site=` override.
- `packages/frontend/src/CustomDomainApp.tsx` - booted by `main.tsx` when `isCustomDomain()`. Resolves host→project once, then serves **site-only** routes (`/`, `/:docId`) under `SiteRouteContext{hostMode:true}`. No auth/app routes. The lookup's `homeDocId` is passed along as a **hint**: on the landing at `/`, `PublicDocPage` requests that doc directly instead of the project first. The lookup is cached (60s), so the doc is only used when its own response says it is still the home doc of a published site; otherwise the page asks the project as before. Tests: `src/CustomDomainApp.test.tsx`.
- `PublicDocPage.tsx` / `SearchPalette.tsx` - base-path/host aware: all in-site links go through `siteHref`/`href(...)`. Path mode → `/s/<slug>/<docId>`; host mode → `/<docId>`.
- Settings UI: `SiteSettingsPage.tsx` → Site group → "Custom Link & Domain" (the `#custom-domain` card lives inside the `features & 1` block). While the mapping is non-active the card re-fetches `GET /domain` every 30s (which lazy-refreshes server-side); an active domain gets a copy-URL button. Admin app flag label: "Custom Link & Domain" (`ProjectsPage.tsx`).

## Deletion / cleanup

- **Explicit unmap** (`DELETE /projects/:id/domain`) calls `removeCustomDomain`: deregister at Cloudflare (best-effort, a failure is logged with the hostname id), then drop the row.
- **Admin unmap** - operators can remove a site's custom domain from the admin panel (Projects → expand row → "Remove custom domain", shown only when one is mapped). Backend `DELETE /api/projects/:id/domain` (`admin/routes/projects.ts`) calls the shared `removeCustomDomain(env, projectId)` helper (CF deregister best-effort + drop the `project_custom_domains` row, returns the removed hostname) and writes a `project.domain.remove` audit entry. The admin list query LEFT JOINs `project_custom_domains` to surface `custom_domain`/`custom_domain_status`. Needs admin's CF vars/secret to point at the **same zone** as the api worker (else CF deregister is a no-op but the row is still dropped).
- **Site deletion** must release the CF hostname too, because `cf_hostname_id` lives only in the `project_custom_domains` row and that row cascades away with the project (`ON DELETE CASCADE`). Both copies of `deleteProjectCascade` (api and admin `lib/projectDelete.ts`) call `releaseCustomDomain(env, projectId)` **before** `DELETE FROM projects`. The admin copy also serves scheduled account deletion (it imports the helper cross-package and needs its own `CF_ZONE_ID`/`CUSTOM_DOMAIN_CNAME_TARGET` vars + `CF_API_TOKEN` secret - else the release is a no-op and an admin delete leaks the hostname).
- Without this, a deleted site would orphan the CF custom hostname: it keeps billing and, since the hostname is globally unique in the zone, blocks any later site from re-adding it.

## Certificate renewal / which DNS records are permanent

Custom hostnames are created **non-wildcard** (`wildcard: false`) with **TXT DCV**. After the cert issues and the hostname is Active:
- **CNAME `their.domain → publish.yourannex.com`** - **permanent**: routes traffic AND is what lets renewal succeed.
- **Ownership TXT (`_cf-custom-hostname.*`)** - one-time; removable once Active.
- **SSL DCV TXT (`_acme-challenge.*`)** - removable once the cert is issued. At **renewal Cloudflare auto-validates via HTTP DCV** (not the TXT), which succeeds as long as the hostname still points at our SaaS target (the CNAME stays) and the customer has no CAA record blocking Cloudflare's CA. Cloudflare answers the HTTP challenge at the edge for the managed cert, so the `*/*` Worker route does NOT interfere. → the UI's "can be removed" notes in `deriveDnsRecords` are correct *for our non-wildcard certs*.
- **Exception:** wildcard custom hostnames WOULD need the TXT to persist for renewal - but we never create wildcard hostnames.
- **Bulletproof alternative (optional, NOT implemented): DCV Delegation** - customer adds a one-time CNAME `_acme-challenge.their.domain → their.domain.<validation-target>.dcv.cloudflare.com`; Cloudflare then manages DCV tokens for every renewal automatically (zone must stay active; don't remove the CNAME). Would require `deriveDnsRecords` to emit the delegation CNAME instead of the SSL validation TXT.

## Serving model / invariants

- A custom domain serves a **published, read-only** site only - never the authenticated app (sessions/JWT are per-origin). Unpublished/unmapped host → `/public/site-by-host` 404 → CustomDomainApp shows a "not live yet" 404.
- Host detection: app hosts = `localhost`, `127.0.0.1`, `*.local`, `cubityfir.st`/`*.cubityfir.st`, `*.workers.dev`, `*.pages.dev`. Anything else = custom domain.
- `/api/*` reaches the API on any host, so public endpoints keep working on the custom domain.
- When `CF_API_TOKEN`/`CF_ZONE_ID`/`CUSTOM_DOMAIN_CNAME_TARGET` are unset, `customDomainsConfigured()` is false → endpoints report "not configured" and never call Cloudflare (safe local dev default).

## One-time Cloudflare zone setup (prod - NOT done by code)

**Lives on a DEDICATED zone - `yourannex.com` (zone id `397deb54a68d306201a295d1793fe84c`), NOT `cubityfir.st`.** The SaaS catch-all is a zone-wide `*/*` Worker route, which on a shared zone hijacks every other host (it once made `i.cubityfir.st` serve the SPA shell instead of R2 objects). A dedicated zone with nothing else on it makes `*/*` safe by construction - `cubityfir.st` keeps zero SaaS routes, so its `i.`/apex/subdomains are untouched with no carve-outs to maintain. (The app itself still serves on `docs.cubityfir.st` via `annex-api`'s exact custom domain - only customer custom hostnames go through `yourannex.com`.)

1. **Enable Cloudflare for SaaS** on the `yourannex.com` zone (paid add-on).
2. **CNAME target**: create a proxied record `publish.yourannex.com AAAA 100::` (orange cloud) - the hostname customers point their CNAME at.
3. **Fallback origin**: set the zone's SaaS fallback origin to `publish.yourannex.com` (the same proxied record doubles as the fallback origin, so the apex stays free). Must reach **Active**.
4. **Worker route**: add `*/*` → `annex-api` on the `yourannex.com` zone (the "Workers as your fallback origin" pattern). This is declared in `packages/api/cloudflare.config.ts` (`triggers.fetch({ pattern: "*/*", zone: "yourannex.com" })`), so deploying creates it. A deploy fails while another worker still holds the route; repoint it in the dashboard first.
5. **Config** (`packages/api/cloudflare.config.ts`): `CF_ZONE_ID = "397deb54a68d306201a295d1793fe84c"`, `CUSTOM_DOMAIN_CNAME_TARGET = "publish.yourannex.com"`, and `npx wrangler secret put CF_API_TOKEN --name annex-api` (token scoped to the **yourannex.com** zone with **SSL and Certificates: Edit**).
6. Customers then add: a **CNAME** `their.domain → publish.yourannex.com`, plus the **TXT** ownership + SSL-DCV records shown in Site Settings.

**Cleanup of the old shared-zone setup:** delete the stale `*/*` Worker route on the `cubityfir.st` zone (deploys won't remove it - they only manage the routes declared in the api's `cloudflare.config.ts`, which now targets `yourannex.com`). No carve-out routes (`*.cubityfir.st/*` → None) are needed once `cubityfir.st` has no `*/*`.

## Local testing

- The real edge routing (custom hostname → cert → Worker) can't be exercised locally. Exercise the **SPA host-mode branch** with `http://localhost:5173/?__site=<projectIdOrSlug>` (dev-only `?__site=` override forces host mode without a host lookup).
- The backend endpoints are unit-testable; the CF calls are gated by `customDomainsConfigured` so they no-op without secrets.
