// Hosts that are "us" (the app), not a customer's custom domain. Anything not
// matching is treated as a mapped custom domain. Suffix checks cover prod
// (docs.cubityfir.st), preview/dev (*.cubityfir.st, *.workers.dev, *.pages.dev)
// and local dev (localhost / 127.0.0.1 / *.local). The SPA uses it to decide
// whether to boot CustomDomainApp, the frontend worker to decide whether to
// inject site-scoped meta / robots / sitemap - so keep this module React-free.
export function isAppHost(host: string): boolean {
  if (host === "localhost" || host === "127.0.0.1") return true;
  if (host.endsWith(".local")) return true;
  if (host === "cubityfir.st" || host.endsWith(".cubityfir.st")) return true;
  if (host.endsWith(".workers.dev") || host.endsWith(".pages.dev")) return true;
  return false;
}
