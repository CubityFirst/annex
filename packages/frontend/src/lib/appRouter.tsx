import type { ReactNode } from "react";
import { createBrowserRouter } from "react-router-dom";

/**
 * One route for everything: App and CustomDomainApp pick the page. This kind of
 * router is what lets a page hold on to unsaved edits (useBlocker).
 *
 * To undo a Back, the router needs `idx`, its own count of history entries, in
 * every entry. The browser's own (a #heading link, an address edited by hand)
 * have none, and moving to one later would skip the question and lose the edits.
 * So they get their number here, before the router looks: the next one, or the
 * same one for a link to the current address, which replaces the entry.
 */
export function createAppRouter(element: ReactNode) {
  let idx: number = window.history.state?.idx ?? 0;
  let href = window.location.href;
  const remember = () => {
    idx = window.history.state?.idx ?? idx;
    href = window.location.href;
  };
  const numberEntry = () => {
    const state = window.history.state;
    if (state?.idx == null) {
      const replaced = window.location.href === href;
      window.history.replaceState({ ...state, idx: replaced ? idx : idx + 1 }, "");
    }
    remember();
  };
  window.addEventListener("popstate", numberEntry);
  // replaceState (a heading's copy-link button) changes the address without any
  // event, so look again before each click acts.
  window.addEventListener("click", remember, true);
  const router = createBrowserRouter([{ path: "*", element }]);
  router.subscribe(remember);
  return router;
}
