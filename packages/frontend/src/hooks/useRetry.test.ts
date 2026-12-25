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
const fire = (target: EventTarget, event: string) => act(() => { target.dispatchEvent(new Event(event)); });
function setup(failures: number) {
  const retry = vi.fn();
  return { retry, ...renderHook((props: { failures: number }) => useRetry(props.failures, retry), { initialProps: { failures } }) };
}

describe("useRetry", () => {
  it("does nothing until something failed, and stops once it worked", () => {
    const { retry, rerender } = setup(0);
    wait(600_000);
    expect(retry).not.toHaveBeenCalled();
    rerender({ failures: 1 });
    wait(5_000);
    expect(retry).toHaveBeenCalledTimes(1);
    rerender({ failures: 0 });
    wait(600_000);
    fire(window, "online");
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it.each([[1, 5], [2, 10], [3, 20], [4, 40], [5, 60], [50, 60]])("after %i failures waits %i s", (failures, seconds) => {
    const { retry } = setup(failures);
    wait(seconds * 1000 - 1);
    expect(retry).not.toHaveBeenCalled();
    wait(1);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it.each(["online", "focus"])("tries at once on %s", (event) => {
    const { retry } = setup(3);
    fire(window, event);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("doesn't try again while a retry is still waiting for its answer", () => {
    const { retry, rerender } = setup(1);
    fire(window, "online");
    fire(window, "focus");
    wait(600_000);
    expect(retry).toHaveBeenCalledTimes(1);
    rerender({ failures: 2 });
    fire(window, "focus");
    expect(retry).toHaveBeenCalledTimes(2);
  });

  it("leaves a hidden page alone and tries once when the user returns", () => {
    const { retry } = setup(1);
    visibility = "hidden";
    wait(600_000);
    expect(retry).not.toHaveBeenCalled();
    visibility = "visible";
    fire(document, "visibilitychange");
    fire(window, "focus");
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
