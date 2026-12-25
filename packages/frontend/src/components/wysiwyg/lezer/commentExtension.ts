import type { MarkdownConfig } from "@lezer/markdown";
import { parseDoubled } from "./parseDoubled";

const PERCENT = 37; // %

// Obsidian-style `%%comment%%` inline comments. Unlike the wikilink brackets,
// the `%%` delimiter is symmetric, so the FIRST `%%` always opens (Obsidian
// treats `%%% x %%` as a comment with content `% x`) - no innermost-wins
// deferral here.
export const Comment: MarkdownConfig = {
  defineNodes: ["MdComment", "MdCommentMark"],
  parseInline: [
    {
      name: "MdComment",
      before: "Emphasis",
      parse(cx, next, pos) {
        if (next !== PERCENT) return -1;
        if (cx.char(pos + 1) !== PERCENT) return -1;
        return parseDoubled(cx, pos, PERCENT, "MdComment", "MdCommentMark");
      },
    },
  ],
};
