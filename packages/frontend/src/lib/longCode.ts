// Long code: the whole text goes on the page at once as plain text, then only
// the part near the screen is coloured, a few lines at a time. Colouring all of
// a 512 KB file in one go froze the tab for seconds and left ~200,000 elements.
//
// Colours are painted with the CSS Custom Highlight API, which draws over the
// text without touching it. Swapping in coloured elements instead would drop
// the reader's selection and the browser's find-in-page match in that part.

import type { BundledLanguage, ThemedToken } from "shiki";
import { getHighlighter, highlightOptions } from "./shiki";

/** Shorter code is highlighted whole (highlightCode), about 0.1 s at most. */
const LONG_CODE_CHARS = 5_000;
/** A chunk is coloured in one go: it ends after this many lines or characters. */
const CHUNK_LINES = 25;
const CHUNK_CHARS = 5_000;
/** Lines longer than this (minified files) stay plain: the cost of one line
 *  grows much faster than its length, and it can't be split up. */
const MAX_LINE_CHARS = 10_000;
/** How long to work before letting the browser respond to input. */
const SLICE_MS = 12;

const CHUNK_CLASS = "code-chunk";

/** True when `code` should go through longCodeHtml + colorNearViewport. */
export function isLongCode(code: string, lang: string): boolean {
  // "ansi" is the one language whose shown text differs from its source.
  return code.length > LONG_CODE_CHARS && lang !== "ansi" && typeof CSS !== "undefined" && "highlights" in CSS;
}

/** The same block highlightCode() returns, uncoloured. Null until the highlighter is ready. */
export function longCodeHtml(code: string): string | null {
  const empty = getHighlighter()?.codeToHtml("", { lang: "text", ...highlightOptions });
  if (!empty) return null;
  const lines = code.replace(/&/g, "&amp;").replace(/</g, "&lt;").split(/\r?\n/);
  const open = `<span class="${CHUNK_CLASS}">`;
  let html = `${empty.slice(0, empty.indexOf("<code>") + 6)}${open}`;
  let count = 0;
  let chars = 0;
  lines.forEach((line, i) => {
    if (count === CHUNK_LINES || (count && chars + line.length > CHUNK_CHARS)) {
      html += `</span>${open}`;
      count = chars = 0;
    }
    html += i < lines.length - 1 ? `${line}\n` : line;
    count++;
    chars += line.length;
  });
  return `${html}</span></code></pre>`;
}

let sheet: HTMLStyleElement | null = null;

/** The page-wide highlight for one pair of colours, with its CSS rules. */
function highlightFor(light: string, dark: string): Highlight {
  const name = `code-${light}-${dark}`.replace(/#/g, "");
  let highlight = CSS.highlights.get(name);
  if (!highlight) {
    highlight = new Highlight();
    CSS.highlights.set(name, highlight);
    sheet ??= document.head.appendChild(document.createElement("style"));
    sheet.append(`::highlight(${name}){color:${light}}.dark ::highlight(${name}){color:${dark}}`);
  }
  return highlight;
}

type Paint = [Highlight, StaticRange][];

/** Works out the coloured ranges of one chunk. Bold and italic (Markdown, diff
 *  headers) are beyond a CSS highlight, so just those words get an element. */
function paintChunk(chunk: Element, lines: ThemedToken[][]): Paint {
  if (chunk.childElementCount) chunk.textContent = chunk.textContent; // coloured before
  const paint: Paint = [];
  let node = chunk.firstChild as Text;
  let from = 0; // where `node` starts in the chunk
  let at = 0;
  const add = (light: string, dark: string, start: number, end: number) => {
    const highlight = highlightFor(light, dark);
    const last = paint.at(-1);
    // Neighbours in one colour share a range.
    if (last?.[0] === highlight && last[1].endContainer === node && last[1].endOffset === start) {
      start = paint.pop()![1].startOffset;
    }
    paint.push([highlight, new StaticRange({ startContainer: node, startOffset: start, endContainer: node, endOffset: end })]);
  };
  for (const line of lines) {
    for (const { content, htmlStyle } of line) {
      const { color, "--shiki-dark": dark, ...font } = (htmlStyle ?? {}) as Record<string, string>;
      const end = at + content.length;
      if (Object.keys(font).length) {
        const styled = node.splitText(at - from);
        node = styled.splitText(content.length);
        from = end;
        const span = document.createElement("span");
        for (const [name, value] of Object.entries(font)) span.style.setProperty(name, value);
        styled.replaceWith(span);
        span.append(styled);
        if (color) paint.push([highlightFor(color, dark), new StaticRange({ startContainer: styled, startOffset: 0, endContainer: styled, endOffset: content.length })]);
      } else if (color && content.trim()) {
        add(color, dark, at - from, end - from);
      }
      at = end;
    }
    at++; // the line break
  }
  return paint;
}

/**
 * Colours the chunks of a longCodeHtml() block as they come near the screen.
 * Returns a function that stops the work and removes the colours.
 */
export function colorNearViewport(host: HTMLElement, lang: string): () => void {
  const h = getHighlighter();
  const chunks = Array.from(host.getElementsByClassName(CHUNK_CLASS));
  if (!h || !h.getLoadedLanguages().includes(lang)) return () => {};

  // No time limit: Shiki's own (0.5 s a line) can hit the first line on a slow
  // device, while the grammar compiles, and miscolour everything after it.
  const options = { ...highlightOptions, lang: lang as BundledLanguage, tokenizeMaxLineLength: MAX_LINE_CHARS, tokenizeTimeLimit: 0 } as const;
  const tokenize = (i: number) => {
    const text = chunks[i].textContent ?? "";
    // Every chunk but the last ends with the line break that separates it from the next.
    const lines = i < chunks.length - 1 ? text.slice(0, -1) : text;
    const result = h.codeToTokens(lines, { ...options, grammarState: states[i] });
    states[i + 1] = result.grammarState;
    return result.tokens;
  };
  // states[i]: where the grammar stands at the start of chunk i, so a string or
  // comment opened far above still colours what follows it.
  const states: ReturnType<typeof h.codeToTokens>["grammarState"][] = [undefined];
  const visible = new Set<number>([0]);
  const shown = new Map<number, Paint>();
  const painted = new Map<number, Paint>();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const wanted = () => {
    const near = new Set(visible);
    for (const i of visible) near.add(i - 1).add(i + 1);
    return Array.from(near).filter(i => i >= 0 && i < chunks.length).sort((a, b) => a - b);
  };

  const update = () => {
    timer = undefined;
    const near = wanted();
    for (const [i, paint] of shown) {
      if (near.includes(i)) continue;
      for (const [highlight, range] of paint) highlight.delete(range);
      shown.delete(i);
    }
    const stopAt = performance.now() + SLICE_MS;
    for (const i of near) {
      if (shown.has(i)) continue;
      let paint = painted.get(i);
      while (!paint) {
        if (performance.now() > stopAt) {
          timer = setTimeout(update);
          return;
        }
        // Jumped ahead: work through the text in between first.
        if (states.length <= i) tokenize(states.length - 1);
        else painted.set(i, paint = paintChunk(chunks[i], tokenize(i)));
      }
      for (const [highlight, range] of paint) highlight.add(range);
      shown.set(i, paint);
    }
  };

  const indexOf = new Map(chunks.map((chunk, i) => [chunk, i]));
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const i = indexOf.get(entry.target)!;
      if (entry.isIntersecting) visible.add(i);
      else visible.delete(i);
    }
    timer ??= setTimeout(update);
  });
  chunks.forEach(chunk => observer.observe(chunk));
  update();

  return () => {
    observer.disconnect();
    clearTimeout(timer);
    for (const paint of shown.values()) for (const [highlight, range] of paint) highlight.delete(range);
  };
}
