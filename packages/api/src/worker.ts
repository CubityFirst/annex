import site from "../../frontend/worker/index";
import api, { DocCollabRoom, type Env as ApiEnv } from "./index";

export { DocCollabRoom };

export interface Env extends ApiEnv {
  // The built SPA (packages/frontend/dist). ASSETS is the R2 bucket.
  SITE_ASSETS: Fetcher;
}

// The deployed worker: the site (packages/frontend/worker) with the API behind
// /api/*. Local dev runs ./index.ts alone, because Vite serves the site there.
export default {
  scheduled: api.scheduled,

  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return site.fetch(request, {
      ASSETS: env.SITE_ASSETS,
      API: { fetch: req => api.fetch(req, env, ctx) },
      IDENTITY_ORIGIN: env.OIDC_ISSUER,
    });
  },
};
