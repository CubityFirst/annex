import type { InlineContext } from "@lezer/markdown";

const BACKSLASH = 92; // \
const NEWLINE = 10; // \n

// Where the last search for each closing character in this block gave up. A
// search that starts before that point would give up there too, so it is
// skipped: a long run of unclosed `[[` would otherwise be read again from every
// one of them.
const unclosedUntil = new WeakMap<InlineContext, Map<number, number>>();

/**
 * Finish parsing a doubled-delimiter span (`[[…]]`, `%%…%%`) whose two-character
 * opener sits at `pos`: find the doubled `close` character on the same line and
 * add a `nodeName` element with a `markName` child per delimiter. Returns -1
 * when the span never closes.
 */
export function parseDoubled(cx: InlineContext, pos: number, close: number, nodeName: string, markName: string): number {
  const gaveUp = unclosedUntil.get(cx);
  if (pos < (gaveUp?.get(close) ?? 0)) return -1;
  let end = pos + 2;
  while (end < cx.end - 1) {
    const ch = cx.char(end);
    if (ch === NEWLINE) break; // single-line only
    if (ch === BACKSLASH) {
      // Backslash-escaped char (e.g. `\]`) is content, never part of a closer.
      // A backslash can't escape the newline - keep the single-line bail intact.
      if (cx.char(end + 1) === NEWLINE) break;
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
  if (gaveUp) gaveUp.set(close, end);
  else unclosedUntil.set(cx, new Map([[close, end]]));
  return -1;
}
