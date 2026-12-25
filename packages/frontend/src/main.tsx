import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import { App, preloadRoute } from "./App";
import { CustomDomainApp } from "./CustomDomainApp";
import { PublicDocPage } from "./lazyPages";
import { preloadGraphView } from "@/components/LazyGraphView";
import { trackPendingWrites } from "@/lib/pendingWrites";
import { isCustomDomain } from "@/lib/siteUrl";
import { TooltipProvider } from "@/components/ui/tooltip";
import { applyFontVarsToRoot, readFontPrefsCookie } from "@/lib/fonts";
import { applyThemeToRoot, readThemePrefsCookie, pathUsesUserTheme, DEFAULT_THEME_PREFS } from "@/lib/theme";
import { isDemoMode } from "@/lib/demo";
import "./pwa";

// Apply the user's saved font choices before React mounts so PublicDocPage and
// the pre-/api/me boot phase of authenticated pages render in the right font
// instead of flashing the default sans stack. Cookie is written by DocsLayout
// whenever font state changes.
applyFontVarsToRoot(readFontPrefsCookie());

// Same rationale for the theme - but the saved theme is in-app only. The
// landing/auth routes always boot to the default (dark) brand look; App keeps
// them there across client-side navigation. index.html hard-codes
// class="dark" so the default case still has zero flash.
applyThemeToRoot(
  pathUsesUserTheme(window.location.pathname) ? readThemePrefsCookie() : DEFAULT_THEME_PREFS,
);

if (import.meta.env.DEV) {
  document.documentElement.setAttribute("data-dev", "true");
}

if (import.meta.env.VITE_BRANCH === "dev") {
  document.title = "Annex (dev)";
}

// On a customer's mapped custom domain we serve a single published site at the
// root (host mode); on our own app hosts we run the full app.
const customDomain = isCustomDomain();
const Root = customDomain ? CustomDomainApp : App;

trackPendingWrites();

// Fetch the first page's code before rendering, so there's no extra loading
// state. A failure is left to the route, which retries and handles it.
async function preloadFirstPage() {
  // On a graph page the graph is the content, so its code starts now too. Not
  // awaited: the page shows its own loading message meanwhile.
  if (/\/graph\/?$/.test(window.location.pathname)) preloadGraphView();
  if (customDomain) {
    // Not awaited: CustomDomainApp must look up the site before it can show
    // anything, so let that request run while the code downloads.
    PublicDocPage.preload().catch(() => {});
    return;
  }
  // Reloading with a profile modal open brings back the page underneath too
  // (React Router keeps a link's state in history.state.usr).
  const underneath: string | undefined = window.history.state?.usr?.backgroundLocation?.pathname;
  await Promise.all([window.location.pathname, underneath].map(path => path && preloadRoute(path)));
}

async function boot() {
  // Demo mode answers every /api call from an in-memory dataset. The patch
  // must be in place before React mounts (pages fetch in their first effects),
  // and the module is dynamically imported so the demo dataset stays out of
  // the normal boot path.
  if (isDemoMode()) {
    const { installDemoServer } = await import("@/lib/demoServer");
    installDemoServer();
  }

  await preloadFirstPage().catch(() => {});

  // One route for everything: App and CustomDomainApp pick the page. This kind of
  // router is what lets a page hold on to unsaved edits (useBlocker).
  const router = createBrowserRouter([{ path: "*", element: <TooltipProvider><Root /></TooltipProvider> }]);

  createRoot(document.getElementById("app")!).render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
}

void boot();
