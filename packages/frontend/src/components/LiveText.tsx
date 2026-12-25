import { useSyncExternalStore, type ReactNode } from "react";

/** Text being typed, kept outside React state so its owner doesn't re-render. */
export function createLiveText() {
  let text = "";
  const subs = new Set<() => void>();
  return {
    get: () => text,
    set: (next: string) => {
      if (next === text) return;
      text = next;
      for (const cb of [...subs]) cb();
    },
    subscribe: (cb: () => void) => {
      subs.add(cb);
      return () => { subs.delete(cb); };
    },
  };
}

/** Renders `children` with the current text. Only this part re-renders on a keystroke. */
export function LiveText({ text, children }: { text: ReturnType<typeof createLiveText>; children: (value: string) => ReactNode }) {
  return children(useSyncExternalStore(text.subscribe, text.get));
}
