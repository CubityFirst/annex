import { useEffect, useRef } from "react";

const FIRST_DELAY_MS = 5_000;
const MAX_DELAY_MS = 60_000;

/**
 * Calls `retry` after a failed load, so nobody has to reload the page: when the
 * connection comes back, when the user returns to the page, or else after a
 * pause (5 s, 10 s, 20 s … 60 s). Not while the page is hidden.
 *
 * `failures` is how many times in a row the load has failed: 0 once it works.
 * There is one retry per failure, so requests never pile up on a slow server.
 */
export function useRetry(failures: number, retry: () => void): void {
  const retryRef = useRef(retry);
  useEffect(() => { retryRef.current = retry; });

  useEffect(() => {
    if (failures === 0) return;
    let done = false;
    const run = () => {
      if (done || document.visibilityState === "hidden") return;
      done = true;
      retryRef.current();
    };
    const timer = setTimeout(run, Math.min(FIRST_DELAY_MS * 2 ** (failures - 1), MAX_DELAY_MS));
    window.addEventListener("online", run);
    window.addEventListener("focus", run);
    document.addEventListener("visibilitychange", run);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", run);
      window.removeEventListener("focus", run);
      document.removeEventListener("visibilitychange", run);
    };
  }, [failures]);
}
