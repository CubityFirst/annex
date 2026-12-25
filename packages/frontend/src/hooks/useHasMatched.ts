import { useEffect, useState } from "react";

/** True once the media query has matched, and from then on: for content that is
 *  only worth loading on some screens but should survive a later resize. */
export function useHasMatched(query: string): boolean {
  const [matched, setMatched] = useState(() => window.matchMedia?.(query).matches ?? true);
  useEffect(() => {
    if (matched) return;
    const mq = window.matchMedia(query);
    const update = () => { if (mq.matches) setMatched(true); };
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [query, matched]);
  return matched;
}
