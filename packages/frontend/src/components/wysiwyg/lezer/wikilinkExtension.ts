import type { MarkdownConfig } from "@lezer/markdown";
import { parseDoubled } from "./parseDoubled";

const OPEN = 91; // [
const CLOSE = 93; // ]

// Lezer extension that claims `[[…]]` before the standard inline-link parser
// sees `[`, so wikilinks parse as a single `Wikilink` node with a pair of
// `WikilinkMark` children for the brackets.
export const Wikilink: MarkdownConfig = {
  defineNodes: ["Wikilink", "WikilinkMark"],
  parseInline: [
    {
      name: "Wikilink",
      before: "Link",
      parse(cx, next, pos) {
        if (next !== OPEN) return -1;
        if (cx.char(pos + 1) !== OPEN) return -1;
        // `[[[…` - decline so the parser retries at pos + 1 and the INNERMOST
        // `[[…]]` wins: `[[[x]]]` parses as `[` + Wikilink(`[[x]]`) + `]`
        // instead of a mis-spanned `[[[x]]`.
        if (cx.char(pos + 2) === OPEN) return -1;
        return parseDoubled(cx, pos, CLOSE, "Wikilink", "WikilinkMark");
      },
    },
  ],
};
