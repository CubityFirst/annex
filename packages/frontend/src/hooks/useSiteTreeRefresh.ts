import { useEffect, useState } from "react";
import { onSiteTreeChanged } from "@/components/SidebarPageTree";

export const RETURN_DEBOUNCE_MS = 50;

// A counter that goes up whenever the site tree should be refetched: at once on
// notifySiteTreeChanged(), and shortly after the user comes back to the page.
//
// Returning to a browser tab fires `visibilitychange` and then, as a separate
// task, `focus`. Both are needed (switching windows may fire only `focus`), so
// they share one trailing timer and a single return gives a single refresh.
export function useSiteTreeRefresh(): number {
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bump = () => setRefresh(n => n + 1);
    const onReturn = () => {
      clearTimeout(timer);
      timer = setTimeout(bump, RETURN_DEBOUNCE_MS);
    };
    const onVisible = () => { if (document.visibilityState === "visible") onReturn(); };
    const off = onSiteTreeChanged(bump);
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      off();
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return refresh;
}
