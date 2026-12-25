// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { notifySiteTreeChanged } from "@/components/SidebarPageTree";
import { RETURN_DEBOUNCE_MS, useSiteTreeRefresh } from "./useSiteTreeRefresh";

let visibility: DocumentVisibilityState = "visible";

// Each event gets its own act(), so React can't merge the updates for us - in a
// browser the two events arrive as separate tasks.
const focus = () => act(() => { window.dispatchEvent(new Event("focus")); });
const setVisibility = (state: DocumentVisibilityState) => act(() => {
  visibility = state;
  document.dispatchEvent(new Event("visibilitychange"));
});
const wait = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useSiteTreeRefresh", () => {
  it("refreshes once when only focus fires", () => {
    const { result } = renderHook(() => useSiteTreeRefresh());
    focus();
    expect(result.current).toBe(0);
    wait(RETURN_DEBOUNCE_MS);
    expect(result.current).toBe(1);
  });

  it("refreshes once when only visibilitychange fires", () => {
    const { result } = renderHook(() => useSiteTreeRefresh());
    setVisibility("visible");
    wait(RETURN_DEBOUNCE_MS);
    expect(result.current).toBe(1);
  });

  it("refreshes once when a tab return fires both", () => {
    const { result } = renderHook(() => useSiteTreeRefresh());
    setVisibility("visible");
    wait(RETURN_DEBOUNCE_MS - 1);
    focus();
    wait(RETURN_DEBOUNCE_MS * 10);
    expect(result.current).toBe(1);
  });

  it("refreshes for each of two separate returns", () => {
    const { result } = renderHook(() => useSiteTreeRefresh());
    for (let i = 0; i < 2; i++) {
      setVisibility("hidden");
      wait(1000);
      setVisibility("visible");
      focus();
      wait(1000);
    }
    expect(result.current).toBe(2);
  });

  it("doesn't refresh when the tab is hidden", () => {
    const { result } = renderHook(() => useSiteTreeRefresh());
    setVisibility("hidden");
    wait(1000);
    expect(result.current).toBe(0);
  });

  it("refreshes at once on a tree change, even while a return is pending", () => {
    const { result } = renderHook(() => useSiteTreeRefresh());
    act(() => notifySiteTreeChanged());
    expect(result.current).toBe(1);
    focus();
    act(() => notifySiteTreeChanged());
    expect(result.current).toBe(2);
    wait(RETURN_DEBOUNCE_MS);
    expect(result.current).toBe(3);
  });

  it("cancels a pending refresh and stops listening on unmount", () => {
    const { unmount } = renderHook(() => useSiteTreeRefresh());
    focus();
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    focus();
    setVisibility("visible");
    expect(vi.getTimerCount()).toBe(0);
  });
});
