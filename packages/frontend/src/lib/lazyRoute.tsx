import { lazy, useEffect, useState, type ComponentType } from "react";
import { writesSettled } from "@/lib/pendingWrites";

// Route-level code splitting. For routes only: a failed load may reload the
// page, which is safe on navigation but not in the middle of a page (a lazy
// diagram or editor widget must never do that).
//
// After a deploy, a tab that was already open can ask for a chunk that no
// longer exists. Reloading fetches the new build, so do that once per route;
// if it still fails, throw so the ErrorBoundary shows.

interface LazyRouteProps {
  /** Called instead of reloading. For routes drawn over a page that stays
   *  mounted, where a reload would discard that page's unsaved edits. */
  onLoadError?: () => void;
}

export type LazyRoute = ComponentType<LazyRouteProps> & { preload: () => Promise<void> };

// One guard per route: with a shared one, DocsLayout loading fine would clear
// it and a page inside that keeps failing would reload forever.
const guardKey = (name: string) => `annex-route-reload:${name}`;

function clearReloadGuard(name: string) {
  try {
    sessionStorage.removeItem(guardKey(name));
  } catch { /* storage blocked: claimReload never reloads either */ }
}

function claimReload(name: string): boolean {
  // Offline, a reload could swap the app for the browser's own error page.
  if (!navigator.onLine) return false;
  try {
    if (sessionStorage.getItem(guardKey(name))) return false;
    sessionStorage.setItem(guardKey(name), "1");
    return true;
  } catch {
    return false; // can't remember that we reloaded, so don't risk a loop
  }
}

// `reload` is a parameter only so tests can observe it.
export function lazyRoute(
  name: string,
  load: () => Promise<ComponentType>,
  reload = () => window.location.reload(),
): LazyRoute {
  let Loaded: ComponentType | null = null;

  const preload = async () => {
    Loaded = await load();
    clearReloadGuard(name);
  };

  // Rendered in place of the page when its chunk fails. Reloading from here
  // rather than from the failed import matters: React keeps the previous page
  // mounted (hidden) while a route loads, so only once this mounts has that
  // page run its unmount cleanup, including any save-on-exit.
  function LoadFailed({ error, onLoadError }: LazyRouteProps & { error: unknown }) {
    const [gaveUp, setGaveUp] = useState(false);
    useEffect(() => {
      if (onLoadError) {
        onLoadError();
        return;
      }
      let cancelled = false;
      void writesSettled().then(settled => {
        if (cancelled) return;
        if (settled && claimReload(name)) reload();
        else setGaveUp(true);
      });
      return () => { cancelled = true; };
    }, []); // eslint-disable-line react-hooks/exhaustive-deps
    if (gaveUp) throw error;
    return null;
  }

  const Lazy = lazy<ComponentType<LazyRouteProps>>(() =>
    preload().then(
      () => ({ default: Loaded! }),
      (error: unknown) => ({ default: props => <LoadFailed {...props} error={error} /> }),
    ),
  );

  // An already loaded page renders straight away, without a Suspense fallback.
  // The choice is kept in state so it can't change (and remount) mid-visit.
  function Route(props: LazyRouteProps) {
    const [Page] = useState<ComponentType<LazyRouteProps>>(() => Loaded ?? Lazy);
    return <Page {...props} />;
  }

  return Object.assign(Route, { preload });
}

// Fetch routes the visitor is likely to open next once the browser is idle.
// Failures are ignored: the route retries when it is actually opened.
export function preloadWhenIdle(routes: LazyRoute[]): () => void {
  const run = () => routes.forEach(route => route.preload().catch(() => {}));
  // Safari has no requestIdleCallback.
  if (typeof window.requestIdleCallback !== "function") {
    const timer = window.setTimeout(run, 2000);
    return () => window.clearTimeout(timer);
  }
  const handle = window.requestIdleCallback(run, { timeout: 5000 });
  return () => window.cancelIdleCallback(handle);
}
