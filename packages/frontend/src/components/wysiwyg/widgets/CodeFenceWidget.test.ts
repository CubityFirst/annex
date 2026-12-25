// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { EditorState, StateField } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";
import { loadHighlighter } from "@/lib/shiki";
import { CodeFenceWidget } from "./CodeFenceWidget";

// jsdom has no highlights; what they look like is covered by lib/longCode.test.ts.
const highlights = new Map<string, Set<{ startContainer: Node }>>();
const colored = () => Array.from(highlights.values()).flatMap(h => Array.from(h));

beforeAll(async () => {
  vi.stubGlobal("CSS", { highlights });
  vi.stubGlobal("Highlight", Set);
  vi.stubGlobal("StaticRange", class { constructor(init: object) { Object.assign(this, init); } });
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  await loadHighlighter("ts");
}, 30_000);
afterAll(() => { vi.unstubAllGlobals(); });

const LONG = "const a = 1; // <note>\n".repeat(400).trimEnd();

/** An editor whose second line is replaced by a new widget on every change, as the decoration walker does. */
function editor(code: () => string) {
  const build = (state: EditorState): DecorationSet =>
    Decoration.set(Decoration.replace({ widget: new CodeFenceWidget("ts", code()), block: true }).range(state.doc.line(2).from, state.doc.line(2).to));
  const field = StateField.define<DecorationSet>({
    create: build,
    update: (value, tr) => (tr.docChanged ? build(tr.state) : value),
    provide: f => EditorView.decorations.from(f),
  });
  const view = new EditorView({ state: EditorState.create({ doc: "one\ntwo\nthree", extensions: field }), parent: document.body });
  return { view, block: () => view.dom.querySelector(".cm-codefence-widget-root")! };
}

describe("CodeFenceWidget with long code", () => {
  it("shows all of the text and colours only its start", async () => {
    const { view, block } = editor(() => LONG);
    expect(block().querySelector("pre.shiki")!.textContent).toBe(LONG);
    await vi.waitFor(() => expect(colored().length).toBeGreaterThan(0));
    const parts = Array.from(block().querySelectorAll(".code-chunk"));
    expect(colored().every(r => parts.slice(0, 2).some(p => p.contains(r.startContainer)))).toBe(true);
    view.destroy();
    expect(colored()).toHaveLength(0);
  });

  it("keeps the block while typing elsewhere, and cleans up after it is gone", async () => {
    let code = LONG;
    const { view, block } = editor(() => code);
    await vi.waitFor(() => expect(colored().length).toBeGreaterThan(0));
    const before = block();
    const ranges = colored();
    view.dispatch({ changes: { from: 0, insert: "typing " } });
    expect(block()).toBe(before);
    expect(colored()).toEqual(ranges);

    code = "short";
    view.dispatch({ changes: { from: 0, insert: "more " } });
    expect(block().querySelector("pre")!.textContent).toBe("short");
    expect(colored()).toHaveLength(0);
    view.destroy();
  });

  it("still highlights short code with elements", () => {
    const { view, block } = editor(() => "const a = 1;");
    expect(block().querySelectorAll(".line span").length).toBeGreaterThan(2);
    view.destroy();
  });
});
