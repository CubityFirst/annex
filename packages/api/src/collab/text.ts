import type * as Y from "yjs";

// CodeMirror counts every line break as one character, so shared text must
// only ever contain "\n": with "\r\n" the editors' offsets drift from the
// room's by one per line and edits land in the wrong place.
export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

interface Span { from: number; to: number; insert: string }

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

// The smallest single replacement that turns `before` into `after`. Never cuts
// a surrogate pair in half: Yjs replaces both halves with U+FFFD if it does.
export function changedSpan(before: string, after: string): Span {
  const max = Math.min(before.length, after.length);
  let start = 0;
  while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  if (start > 0 && isHighSurrogate(before.charCodeAt(start - 1))) start--;
  let end = 0;
  while (end < max - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end++;
  if (end > 0 && isLowSurrogate(before.charCodeAt(before.length - end))) end--;
  return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}

// Edits the shared text into `next`, touching only the part that differs so
// the other editors' cursors stay put.
export function replaceText(ytext: Y.Text, next: string): void {
  const { from, to, insert } = changedSpan(ytext.toString(), next);
  if (from === to && insert === "") return;
  ytext.doc!.transact(() => {
    if (to > from) ytext.delete(from, to - from);
    if (insert) ytext.insert(from, insert);
  });
}

// What a room holding `live` should hold after `next` was saved over `base`
// from outside it. Changes to different parts of the document are both kept;
// where they overlap the explicit save wins.
export function mergeSavedText(base: string, next: string, live: string): string {
  if (next === base) return live;
  const saved = changedSpan(base, next);
  const edited = changedSpan(base, live);
  if (saved.to <= edited.from) {
    return live.slice(0, saved.from) + saved.insert + live.slice(saved.to);
  }
  if (saved.from >= edited.to) {
    const shift = edited.insert.length - (edited.to - edited.from);
    return live.slice(0, saved.from + shift) + saved.insert + live.slice(saved.to + shift);
  }
  return next;
}
