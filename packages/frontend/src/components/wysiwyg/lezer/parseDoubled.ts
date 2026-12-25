import type { InlineContext } from "@lezer/markdown";

const BACKSLASH = 92; // \
const NEWLINE = 10; // \n

/**
 * Finish parsing a doubled-delimiter span (`[[…]]`, `%%…%%`) whose two-character
 * opener sits at `pos`: find the doubled `close` character on the same line and
 * add a `nodeName` element with a `markName` child per delimiter. Returns -1
 * when the span never closes.
 */
export function parseDoubled(cx: InlineContext, pos: number, close: number, nodeName: string, markName: string): number {
  let end = pos + 2;
  while (end < cx.end - 1) {
    const ch = cx.char(end);
    if (ch === NEWLINE) return -1; // single-line only
    if (ch === BACKSLASH) {
      // Backslash-escaped char (e.g. `\]`) is content, never part of a closer.
      // A backslash can't escape the newline - keep the single-line bail intact.
      if (cx.char(end + 1) === NEWLINE) return -1;
      end += 2;
      continue;
    }
    if (ch === close && cx.char(end + 1) === close) {
      return cx.addElement(cx.elt(nodeName, pos, end + 2, [
        cx.elt(markName, pos, pos + 2),
        cx.elt(markName, end, end + 2),
      ]));
    }
    end++;
  }
  return -1;
}
