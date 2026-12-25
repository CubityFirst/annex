import { Component } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

// Stands in for the real editor in the one way that matters here: it empties
// its scene in componentWillUnmount (checked against 0.18.1), so whatever
// reads the drawing after that gets a blank one.
interface El { id: string; version: number }
let draw: (id: string) => void;
vi.mock("@excalidraw/excalidraw", () => ({
  Excalidraw: class extends Component<{ excalidrawAPI: (api: unknown) => void; initialData: { elements?: El[] }; onChange: () => void }> {
    elements: El[] = this.props.initialData?.elements ?? [];
    componentDidMount() {
      this.props.excalidrawAPI({ getSceneElements: () => this.elements, getAppState: () => ({}), getFiles: () => ({}) });
      draw = id => { this.elements = [...this.elements, { id, version: 1 }]; this.props.onChange(); };
    }
    componentWillUnmount() { this.elements = []; }
    render() { return null; }
  },
  serializeAsJSON: (elements: El[]) => JSON.stringify({ elements }),
  getSceneVersion: (elements: El[]) => elements.length,
}));
vi.mock("@excalidraw/excalidraw/index.css", () => ({}));

import ExcalidrawCanvas from "./ExcalidrawCanvas";

let puts: { url: string; ids: string[] }[];
let holdPut: Promise<void> | null;
const fetcher = async (url: string, init?: RequestInit) => {
  if (init?.method !== "PUT") return Response.json({ elements: [{ id: "old", version: 1 }] }, { headers: { ETag: '"1"' } });
  const { elements } = JSON.parse(init.body as string) as { elements: El[] };
  puts.push({ url, ids: elements.map(e => e.id) });
  await holdPut;
  return Response.json({ ok: true, data: { id: "f", size: 1, updated_at: "2026-01-01" } }, { headers: { ETag: `"${puts.length + 1}"` } });
};
// The page's top bar, where the Save button goes.
let slot: HTMLElement;
const canvas = (file: string) => (
  <ExcalidrawCanvas key={file} contentUrl={`/files/${file}`} fetcher={fetcher} readOnly={false} name={file} theme="light" saveSlot={slot} />
);
// Twice: once to load the drawing, once more for the canvas to settle after it.
const settle = async () => {
  for (let i = 0; i < 2; i++) await act(() => vi.advanceTimersByTimeAsync(1000));
};

beforeEach(() => { vi.useFakeTimers(); puts = []; holdPut = null; slot = document.body.appendChild(document.createElement("div")); });
afterEach(() => { cleanup(); slot.remove(); vi.useRealTimers(); });

describe("editing a drawing that has only just opened", () => {
  // Loads the drawing, but stops well before the canvas has settled.
  const open = async () => {
    const view = render(canvas("a"));
    await act(() => vi.advanceTimersByTimeAsync(50));
    return view;
  };

  it("counts the first shape as unsaved, and saves it on leaving", async () => {
    const { unmount } = await open();
    fireEvent.pointerDown(document.body);
    act(() => draw("early"));
    await settle();
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    unmount();
    expect(puts).toEqual([{ url: "/files/a", ids: ["old", "early"] }]);
  });

  it("doesn't count a click that changes nothing", async () => {
    await open();
    fireEvent.pointerDown(document.body);
    await settle();
    expect(screen.getByRole("button", { name: "Saved" })).toBeDisabled();
  });
});

describe("leaving a drawing", () => {
  it("saves the unsaved edits to that drawing, not a blank one", async () => {
    const { rerender } = render(canvas("a"));
    await settle();
    act(() => draw("new"));
    rerender(canvas("b"));
    await settle();
    expect(puts).toEqual([{ url: "/files/a", ids: ["old", "new"] }]);
  });

  it("sends nothing when there was nothing to save", async () => {
    const { unmount } = render(canvas("a"));
    await settle();
    unmount();
    await settle();
    expect(puts).toEqual([]);
  });

  it("doesn't follow a save that is still under way with a blank one", async () => {
    let finish!: () => void;
    holdPut = new Promise(r => { finish = r; });
    const { unmount } = render(canvas("a"));
    await settle();
    act(() => draw("new"));
    fireEvent.click(screen.getByRole("button", { name: /save/i }));
    act(() => draw("newer"));
    unmount();
    finish();
    await settle();
    expect(puts.map(p => p.ids)).toEqual([["old", "new"], ["old", "new", "newer"]]);
  });
});
