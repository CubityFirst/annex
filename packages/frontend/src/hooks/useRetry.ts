import { useEffect, useRef, useState } from "react";

const FIRST_DELAY_MS = 5_000;
const MAX_DELAY_MS = 60_000;

/**
 * While `failed`, calls `retry` when the connection comes back, when the user
 * returns to the page, and now and then in between (5 s, 10 s, 20 s … 60 s), so
 * nobody has to reload. Not while the page is hidden. Keep `failed` true until
 * a retry succeeds, so that the pauses grow.
 */
export function useRetry(failed: boolean, retry: () => void): void {
  const [tries, setTries] = useState(0);
  const retryRef = useRef(retry);
  useEffect(() => { retryRef.current = retry; });

  useEffect(() => {
    if (!failed) { setTries(0); return; }
    // One go per round: coming back to a tab fires several of these at once.
    let done = false;
    const run = () => {
      if (done || document.visibilityState === "hidden") return;
      done = true;
      setTries(n => n + 1);
      retryRef.current();
    };
    const timer = setTimeout(run, Math.min(FIRST_DELAY_MS * 2 ** tries, MAX_DELAY_MS));
    window.addEventListener("online", run);
    window.addEventListener("focus", run);
    document.addEventListener("visibilitychange", run);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", run);
      window.removeEventListener("focus", run);
      document.removeEventListener("visibilitychange", run);
    };
  }, [failed, tries]);
}
