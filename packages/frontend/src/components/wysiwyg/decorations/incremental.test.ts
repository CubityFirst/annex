import { describe, it, expect } from "vitest";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { DecorationSet } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { syntaxTree } from "@codemirror/language";
import { Wikilink } from "../lezer/wikilinkExtension";
import { Comment } from "../lezer/commentExtension";
import { rendererCtxFacet } from "../context/rendererCtxFacet";
import { calloutFoldField } from "./calloutFold";
import { decorationField } from ".";
import { buildDecorations } from "./walker";
import { updateDecorations } from "./incremental";

const PIECES = [
  "# Same title\n\n", "## Same title\n", "# Other `code` title #\n\n", "Plain **bold** and *it* [l](https://a.b) [[Page]].\n\n",
  "| a | b |\n| - | - |\n| 1 | **2** |\n\n", "> [!tip]+ Tip\n> body *text*\n> > nested\n\n", "> quote\nlazy\n\n",
  "- one\n- two\n  - three **b**\n\n  para\n- [ ] task\n\n", "1. one\n2. two\n\n", "```js\nlet a = 1;\n```\n\n", "---\n\n", "\n",
  "![i](/x.png){width=20}\n\n", "roll `dice: 2d6` %%hidden%% <https://a.b>\n\n", "text\n===\n\n", "<div>\nhtml\n</div>\n\n", "[^1]: note\n\n",
];
const INSERTS = ["a", " ", "\n", "\n\n", "```\n", "```", "# ", "> ", "- ", "| ", "**", "---\n", "`", "    ", "<div>\n", ...PIECES];

function rng(seed: number) {
  return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
}
function dump(set: DecorationSet, length: number): string[] {
  const out: string[] = [];
  set.between(0, length, (from, to, d) => {
    const { widget, ...spec } = d.spec as Record<string, unknown>;
    out.push(`${from}-${to} ${JSON.stringify(spec)} ${widget ? `${(widget as object).constructor.name}${JSON.stringify(widget)}` : ""}`);
  });
  return out.sort();
}

describe.each([true, false])("updateDecorations (reveal %s)", (revealOnCursor) => {
  it("always equals a full rebuild", () => {
    let reused = 0, steps = 0;
    for (let seed = 1; seed <= 150; seed++) {
      const rand = rng(seed);
      const pick = <T,>(list: T[]) => list[Math.floor(rand() * list.length)]!;
      let doc = seed % 4 === 0 ? "---\ntitle: x\n# c: y\n---\n\n" : "";
      for (let i = 0; i < 14; i++) doc += pick(PIECES);
      let state = EditorState.create({
        doc,
        extensions: [
          markdown({ base: markdownLanguage, extensions: [Wikilink, Comment] }),
          rendererCtxFacet.of({ isPublic: false, revealOnCursor }), calloutFoldField, decorationField,
        ],
      });
      for (let step = 0; step < 25; step++) {
        const len = state.doc.length, at = Math.floor(rand() * (len + 1)), kind = rand();
        const to = Math.min(len, at + Math.floor(rand() * (rand() < 0.2 ? 80 : 4)));
        const tr = kind < 0.25
          ? state.update({ selection: EditorSelection.range(at, to) })
          : kind < 0.5 ? state.update({ changes: { from: at, to } })
          : kind < 0.6 ? state.update({ changes: [{ from: at, insert: pick(INSERTS) }, { from: to, insert: pick(INSERTS) }] })
          : state.update({ changes: { from: at, to: rand() < 0.7 ? at : to, insert: pick(INSERTS) }, selection: { anchor: at } });
        const before = state;
        state = tr.state;
        expect(syntaxTree(state).length).toBe(state.doc.length);
        steps++;
        if (updateDecorations(before.field(decorationField), tr)) reused++;
        const context = `seed ${seed} step ${step}\n${JSON.stringify(before.doc.toString())}\n${JSON.stringify(tr.changes)}`;
        expect(dump(state.field(decorationField), state.doc.length), context).toEqual(dump(buildDecorations(state), state.doc.length));
      }
    }
    expect(reused / steps).toBeGreaterThan(0.5);
  });
});
