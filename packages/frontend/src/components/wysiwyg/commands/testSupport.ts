// Shared helper for the command test suites. Test-only module (imported
// exclusively from *.test.ts files - never from app code).
import { EditorState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";

/** Fully-parsed state (GFM comes from markdownLanguage) with the selection at `anchor`(-`head`). */
export function stateFor(doc: string, anchor: number, head = anchor): EditorState {
  const state = EditorState.create({
    doc,
    selection: { anchor, head },
    extensions: [markdown({ base: markdownLanguage })],
  });
  ensureSyntaxTree(state, doc.length, 5000);
  return state;
}
