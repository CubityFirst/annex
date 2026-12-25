// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { forceParsing, syntaxTree } from "@codemirror/language";
import { rendererCtxFacet } from "../context/rendererCtxFacet";
import { calloutFoldField } from "./calloutFold";
import { decorationField } from ".";
import { buildDecorations } from "./walker";
import { updateDecorations } from "./incremental";

const SECTION = "# Same title\n\nSome **bold** words and `code`.\n\n- one\n  - *two*\n\n> [!tip] Tip\n> body\n\n```js\nlet a = 1;\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n";
const INSERTS = ["a", "\n\n", "```\n", "# New\n", "> ", "- ", "**"];

// A long document is typed in while the parser is still working through it.
describe("updateDecorations while the document is being parsed", () => {
  it("always equals a full rebuild", () => {
    let partial = 0, reused = 0, seed = 7;
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
    const check = EditorView.updateListener.of((u) => {
      for (const tr of u.transactions) {
        if (syntaxTree(tr.state).length < tr.state.doc.length) partial++;
        if (updateDecorations(tr.startState.field(decorationField), tr)) reused++;
      }
      const list = (set: ReturnType<typeof buildDecorations>) => {
        const out: string[] = [];
        set.between(0, u.state.doc.length, (from, to, d) => {
          const { widget, ...spec } = d.spec as Record<string, unknown>;
          out.push(`${from}-${to} ${JSON.stringify(spec)} ${widget ? (widget as object).constructor.name + JSON.stringify(widget) : ""}`);
        });
        return out.sort().join("\n");
      };
      if (list(u.state.field(decorationField)) !== list(buildDecorations(u.state))) different.push(`seed ${seed}`);
    });
    const different: string[] = [];
    for (let round = 0; round < 3; round++) {
      const view = new EditorView({
        state: EditorState.create({
          doc: SECTION.repeat(400),
          extensions: [markdown({ base: markdownLanguage }), rendererCtxFacet.of({ isPublic: false, revealOnCursor: true }), calloutFoldField, decorationField, check],
        }),
      });
      for (let step = 0; step < 40; step++) {
        const parsed = syntaxTree(view.state).length;
        // Half of the edits land near the place the parser has reached.
        const at = Math.min(view.state.doc.length, Math.floor(rand() < 0.5 ? rand() * view.state.doc.length : Math.max(0, parsed - 200 + rand() * 400)));
        view.dispatch({ changes: { from: at, to: Math.min(view.state.doc.length, at + (rand() < 0.3 ? 5 : 0)), insert: INSERTS[Math.floor(rand() * INSERTS.length)] }, selection: { anchor: at } });
        if (rand() < 0.4) forceParsing(view, Math.min(view.state.doc.length, parsed + Math.floor(rand() * 6000)), 5);
      }
      view.destroy();
    }
    expect(different).toEqual([]);
    expect(partial).toBeGreaterThan(20);
    expect(reused).toBeGreaterThan(20);
  }, 60_000);
});
