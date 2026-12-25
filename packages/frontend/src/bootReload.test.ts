// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The inline script in index.html, run as the browser would, with a page whose
// files are missing.
const html = readFileSync("index.html", "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";
const ORIGIN = "https://docs.cubityfir.st";

let onError: ((e: { target: unknown }) => void) | undefined;
let reload: ReturnType<typeof vi.fn>;
let stored: Record<string, string>;
let online: boolean;
let storage: { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void };

/** Loads the page afresh, as each reload does. */
function load() {
  document.body.innerHTML = '<div id="app"></div>';
  onError = undefined;
  new Function("addEventListener", "location", "sessionStorage", "navigator", script)(
    (type: string, handler: typeof onError) => { if (type === "error") onError = handler; },
    { origin: ORIGIN, reload }, storage, { onLine: online },
  );
}
const missing = (tag: "script" | "link", url = `${ORIGIN}/assets/index-GONE.${tag === "script" ? "js" : "css"}`) => {
  const el = document.createElement(tag);
  if (tag === "script") el.setAttribute("src", url);
  else { el.setAttribute("rel", "stylesheet"); el.setAttribute("href", url); }
  onError?.({ target: el });
};
const message = () => document.getElementById("app")!.textContent;

beforeEach(() => {
  vi.useFakeTimers();
  reload = vi.fn();
  stored = {};
  online = true;
  storage = { getItem: k => stored[k] ?? null, setItem: (k, v) => { stored[k] = v; } };
});

describe("a page whose own files are missing", () => {
  it.each(["script", "link"] as const)("reloads once for a missing %s", tag => {
    load();
    missing(tag);
    missing("script");
    vi.runAllTimers();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("gives up with a message after five reloads, and starts afresh a minute later", () => {
    for (let i = 0; i < 5; i++) { load(); missing("script"); vi.runAllTimers(); }
    expect(reload).toHaveBeenCalledTimes(5);
    expect(message()).toBe("");
    load();
    missing("script");
    vi.runAllTimers();
    expect(reload).toHaveBeenCalledTimes(5);
    expect(message()).toContain("This page couldn’t load.");
    vi.advanceTimersByTime(61_000);
    load();
    missing("script");
    vi.runAllTimers();
    expect(reload).toHaveBeenCalledTimes(6);
  });

  it.each([
    ["offline", () => { online = false; }],
    ["storage is blocked", () => { storage.getItem = () => { throw new Error("blocked"); }; }],
  ])("shows the message instead of reloading when %s", (_name, arrange) => {
    arrange();
    load();
    missing("script");
    vi.runAllTimers();
    expect(reload).not.toHaveBeenCalled();
    expect(message()).toContain("This page couldn’t load.");
  });

  it("never reloads once the app is on screen, or for another site's script", () => {
    load();
    missing("script", "https://static.cloudflareinsights.com/beacon.min.js");
    document.getElementById("app")!.innerHTML = "<main>Unsaved edits</main>";
    missing("link");
    vi.runAllTimers();
    expect(reload).not.toHaveBeenCalled();
    expect(message()).toBe("Unsaved edits");
  });
});
