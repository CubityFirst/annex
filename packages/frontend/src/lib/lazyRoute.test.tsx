import { Suspense, useEffect } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { lazyRoute, preloadWhenIdle, type LazyRoute } from "./lazyRoute";
import { trackPendingWrites } from "./pendingWrites";

const Page = () => <p>the page</p>;
const missingChunk = () => Promise.reject(new Error("missing chunk"));

function show(Route: LazyRoute) {
  return render(
    <ErrorBoundary>
      <Suspense fallback={<p>loading</p>}><Route /></Suspense>
    </ErrorBoundary>,
  );
}

// Longer than the wait for in-flight writes, so "never reloads" means it.
const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 400)));

beforeEach(() => {
  sessionStorage.clear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("lazyRoute", () => {
  it("shows the fallback, then the page", async () => {
    const reload = vi.fn();
    show(lazyRoute("Page", async () => Page, reload));
    expect(screen.getByText("loading")).toBeInTheDocument();
    expect(await screen.findByText("the page")).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });

  it("renders a preloaded page without a fallback", async () => {
    const Route = lazyRoute("Page", async () => Page);
    await Route.preload();
    show(Route);
    expect(screen.getByText("the page")).toBeInTheDocument();
  });

  it("reloads once when the chunk is missing, then shows the error instead of looping", async () => {
    const reload = vi.fn();
    const first = show(lazyRoute("Page", missingChunk, reload));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
    first.unmount();

    // A fresh wrapper with the same sessionStorage is what a reload gives us.
    show(lazyRoute("Page", missingChunk, reload));
    expect(await screen.findByRole("alert")).toHaveTextContent("missing chunk");
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("allows another reload after that route has loaded, but not after a different one has", async () => {
    const reload = vi.fn();
    show(lazyRoute("Page", missingChunk, reload)).unmount();
    show(lazyRoute("Page", missingChunk, reload));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));

    await lazyRoute("Layout", async () => Page).preload();
    const blocked = show(lazyRoute("Page", missingChunk, reload));
    await settle();
    expect(reload).toHaveBeenCalledTimes(1);
    blocked.unmount();

    await lazyRoute("Page", async () => Page).preload();
    show(lazyRoute("Page", missingChunk, reload));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
  });

  it("shows the error without reloading when offline or when storage is blocked", async () => {
    const reload = vi.fn();
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const offline = show(lazyRoute("Page", missingChunk, reload));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    offline.unmount();
    online.mockRestore();

    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    show(lazyRoute("Page", missingChunk, reload));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });

  it("calls onLoadError instead of reloading for a route drawn over another page", async () => {
    const reload = vi.fn();
    const onLoadError = vi.fn();
    const Modal = lazyRoute("Modal", missingChunk, reload);
    render(<Suspense fallback={null}><Modal onLoadError={onLoadError} /></Suspense>);
    await waitFor(() => expect(onLoadError).toHaveBeenCalledTimes(1));
    await settle();
    expect(reload).not.toHaveBeenCalled();
  });

  it("lets the page being left clean up and finish saving before it reloads", async () => {
    const events: string[] = [];
    let finishSave = () => {};
    const realFetch = window.fetch;
    window.fetch = vi.fn(() => new Promise<Response>(resolve => {
      events.push("save started");
      finishSave = () => { events.push("save finished"); resolve(new Response()); };
    }));
    trackPendingWrites();

    // Like the drawing editor: warns on unload, saves when unmounted.
    function Editor() {
      const navigate = useNavigate();
      useEffect(() => {
        const warn = (e: Event) => e.preventDefault();
        window.addEventListener("beforeunload", warn);
        return () => {
          window.removeEventListener("beforeunload", warn);
          void fetch("/api/files/1/content", { method: "PUT" });
        };
      }, []);
      return <button onClick={() => navigate("/next")}>leave</button>;
    }
    const Next = lazyRoute("Next", missingChunk, () => {
      const unload = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(unload);
      events.push(unload.defaultPrevented ? "reload blocked" : "reload");
    });
    render(
      <MemoryRouter>
        <Suspense fallback={<p>loading</p>}>
          <Routes>
            <Route path="/" element={<Editor />} />
            <Route path="/next" element={<Next />} />
          </Routes>
        </Suspense>
      </MemoryRouter>,
    );
    act(() => screen.getByText("leave").click());
    await settle();
    expect(events).toEqual(["save started"]);
    finishSave();
    await settle();
    expect(events).toEqual(["save started", "save finished", "reload"]);
    window.fetch = realFetch;
  });
});

describe("preloadWhenIdle", () => {
  it("falls back to a timer without requestIdleCallback, ignores failures and can be cancelled", async () => {
    vi.useFakeTimers();
    try {
      const load = vi.fn(async () => Page);
      const routes = [lazyRoute("Broken", missingChunk), lazyRoute("Page", load)];
      preloadWhenIdle(routes)();
      await vi.runAllTimersAsync();
      expect(load).not.toHaveBeenCalled();
      preloadWhenIdle(routes);
      await vi.runAllTimersAsync();
      expect(load).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
