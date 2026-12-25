// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import * as headingSlug from "@/lib/headingSlug";
import { useActiveHeading } from "./useActiveHeading";

// jsdom has no layout: every line gets CodeMirror's default height from the
// top of the window, so the marker sits on the last heading above 25% of it.
let view: EditorView;

function mount(content: string) {
  const parent = document.createElement("div");
  parent.className = "cm-wysiwyg--reading";
  document.body.appendChild(parent);
  view = new EditorView({ doc: content, parent });
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  cleanup();
  view.destroy();
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useActiveHeading", () => {
  it("marks the last heading above the threshold", () => {
    const content = ["# One", "text", "## Two", ...Array<string>(200).fill("text"), "## Three"].join("\n");
    mount(content);
    const { result } = renderHook(() => useActiveHeading(content, ["one", "two", "three", "gone"]));
    expect(result.current).toBeNull();
    act(() => { vi.advanceTimersByTime(200); });
    expect(result.current).toBe("two");
  });

  it("scans the document once, however many headings it has", () => {
    const ids = Array.from({ length: 300 }, (_, i) => `part-${i}`);
    const content = ids.map((id, i) => `## Part ${i}\n\n${id}`).join("\n");
    mount(content);
    const split = vi.spyOn(String.prototype, "split");
    const lookups = vi.spyOn(headingSlug, "findHeadingLines");
    const { rerender } = renderHook(() => useActiveHeading(content, ids));
    rerender();
    expect(lookups).toHaveBeenCalledTimes(1);
    expect(split.mock.contexts.filter(s => String(s) === content)).toHaveLength(1);
  });
});
