import type { ReactNode } from "react";
import { createBrowserRouter } from "react-router-dom";

/**
 * One route for everything: App and CustomDomainApp pick the page. This kind of
 * router is what lets a page hold on to unsaved edits (useBlocker).
 *
 * To undo a Back, the router needs `idx`, its own count of history entries, in
 * every entry. Ones it didn't make (a #heading link, an address edited by hand,
 * navigateSpa) have none, and moving to one would skip the question and lose
 * the edits. So they get their number here, before the router looks.
 */
export function createAppRouter(element: ReactNode) {
  let idx: number = window.history.state?.idx ?? 0;
  const numberEntry = () => {
    const state = window.history.state;
    if (state?.idx == null) window.history.replaceState({ ...state, idx: idx + 1 }, "");
    idx = window.history.state.idx;
  };
  window.addEventListener("popstate", numberEntry);
  const router = createBrowserRouter([{ path: "*", element }]);
  router.subscribe(() => { idx = window.history.state?.idx ?? idx; });
  return router;
}
