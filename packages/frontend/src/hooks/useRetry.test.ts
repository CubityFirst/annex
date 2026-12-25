// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useRetry } from "./useRetry";

let visibility: DocumentVisibilityState;
beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
function setup(failed: boolean) {
  const retry = vi.fn();
  return { retry, ...renderHook((props: { failed: boolean }) => useRetry(props.failed, retry), { initialProps: { failed } }) };
}

describe("useRetry", () => {
  it("does nothing until something failed, and stops once it worked", () => {
    const { retry, rerender } = setup(false);
    wait(600_000);
    expect(retry).not.toHaveBeenCalled();
    rerender({ failed: true });
    wait(5_000);
    expect(retry).toHaveBeenCalledTimes(1);
    rerender({ failed: false });
    wait(600_000);
    act(() => { window.dispatchEvent(new Event("online")); });
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("waits longer each time, up to a minute", () => {
    const { retry } = setup(true);
    for (const [seconds, calls] of [[5, 1], [9, 1], [1, 2], [20, 3], [40, 4], [59, 4], [1, 5], [60, 6]]) {
      wait(seconds * 1000);
      expect(retry).toHaveBeenCalledTimes(calls);
    }
  });

  it.each(["online", "focus"])("tries at once on %s", (event) => {
    const { retry } = setup(true);
    act(() => { window.dispatchEvent(new Event(event)); });
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("leaves a hidden page alone and tries once when the user returns", () => {
    const { retry } = setup(true);
    visibility = "hidden";
    wait(600_000);
    expect(retry).not.toHaveBeenCalled();
    visibility = "visible";
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
    });
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
