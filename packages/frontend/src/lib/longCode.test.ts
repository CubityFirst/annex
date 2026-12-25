// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from "vitest";
import { highlightCode, loadHighlighter } from "./shiki";
import { colorNearViewport, isLongCode, longCodeHtml } from "./longCode";

// jsdom has neither highlights nor layout: ranges are kept as plain data, and
// each test says which chunks are on screen.
class FakeRange {
  startContainer!: Node; startOffset!: number; endContainer!: Node; endOffset!: number;
  constructor(init: object) { Object.assign(this, init); }
}
let onScreen: (entries: { target: Element; isIntersecting: boolean }[]) => void;
const highlights = new Map<string, Set<FakeRange>>();

beforeAll(async () => {
  vi.stubGlobal("CSS", { highlights });
  vi.stubGlobal("Highlight", Set);
  vi.stubGlobal("StaticRange", FakeRange);
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof onScreen) { onScreen = callback; }
    observe() {}
    disconnect() {}
  });
  await Promise.all([loadHighlighter("typescript"), loadHighlighter("markdown"), loadHighlighter("json")]);
  // Compile the grammars first: a line that takes over 0.5 s comes out miscoloured
  // in the whole-file highlight these tests compare with.
  highlightCode(TS, "typescript");
  highlightCode(MD, "markdown");
}, 30_000);
afterAll(() => { vi.unstubAllGlobals(); });

let host: HTMLElement;
beforeEach(() => { host = document.createElement("div"); });

const chunks = () => Array.from(host.querySelectorAll(".code-chunk"));
const ranges = () => Array.from(highlights.values()).flatMap(h => Array.from(h));
const coloredChunks = () => chunks().flatMap((c, i) => (ranges().some(r => c.contains(r.startContainer)) ? [i] : []));

/** "x light dark font" for each visible character of the block. */
function characters(): string[] {
  const painted = Array.from(highlights).flatMap(([name, h]) => Array.from(h, range => ({ range, color: name.split("-").slice(1).map(c => `#${c.toLowerCase()}`).join(" ") })));
  const hex = (rgb: string) => rgb.replace(/^rgb\((\d+), (\d+), (\d+)\)$/, (_, ...c) => `#${c.slice(0, 3).map(n => Number(n).toString(16).padStart(2, "0")).join("")}`);
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  const out: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const { style } = node.parentElement!;
    const mine = painted.filter(p => p.range.startContainer === node);
    Array.from({ length: node.nodeValue!.length }, (_, i) => i).forEach(i => {
      const char = node!.nodeValue![i];
      if (!char.trim()) return;
      const color = mine.find(p => p.range.startOffset <= i && i < p.range.endOffset)?.color
        ?? `${hex(style.color)} ${style.getPropertyValue("--shiki-dark")}`.toLowerCase();
      out.push(`${char} ${color} ${style.fontWeight} ${style.fontStyle} ${style.textDecoration}`);
    });
  }
  return out;
}

async function showAll(lang: string) {
  const stop = colorNearViewport(host, lang);
  onScreen(chunks().map(target => ({ target, isIntersecting: true })));
  await vi.waitFor(() => expect(coloredChunks()).toHaveLength(chunks().length), { timeout: 10_000 });
  return stop;
}

const TS = `const a = \`open\n${"still ${1 + 2} text\n".repeat(120)}\`; /* open\n${"it's a comment\n".repeat(120)}*/ let z = 1;\n${"const s = \"é 👍 <b>&amp;\"; // note\n".repeat(60)}`;
const MD = "# Title & more\n\nSome **bold** and *italic* and `code` [link](https://example.test).\n\n".repeat(80);

describe("long code", () => {
  it.each([["typescript", TS], ["markdown", MD]])("ends up with the text and colours of a whole-file highlight (%s)", async (lang, code) => {
    host.innerHTML = highlightCode(code, lang)!;
    const before = { text: host.textContent, characters: characters() };

    expect(isLongCode(code, lang)).toBe(true);
    host.innerHTML = longCodeHtml(code)!;
    expect(host.textContent).toBe(before.text);
    const stop = await showAll(lang);
    expect(host.textContent).toBe(before.text);
    expect(characters()).toEqual(before.characters);

    stop();
    expect(ranges()).toHaveLength(0);
  }, 20_000);

  it("colours only what is near the screen, and drops it again after scrolling on", async () => {
    host.innerHTML = longCodeHtml(TS)!;
    const stop = colorNearViewport(host, "typescript");
    await vi.waitFor(() => expect(coloredChunks()).toEqual([0, 1]));

    const last = chunks().length - 1;
    onScreen([{ target: chunks()[0], isIntersecting: false }, { target: chunks()[last], isIntersecting: true }]);
    await vi.waitFor(() => expect(coloredChunks()).toEqual([last - 1, last]), { timeout: 10_000 });
    stop();
  }, 20_000);

  it("leaves the text nodes alone, so a selection in them survives", async () => {
    host.innerHTML = longCodeHtml(TS)!;
    const nodes = chunks().map(c => c.firstChild);
    const stop = await showAll("typescript");
    expect(chunks().map(c => c.firstChild)).toEqual(nodes);
    expect(chunks().every(c => c.childNodes.length === 1)).toBe(true);
    stop();
  }, 20_000);

  it("keeps a minified line plain, and colours what follows it", async () => {
    const code = `{"a":1}\n${'{"b":[1,2]},'.repeat(5000)}\n{"c":2}\n`;
    host.innerHTML = longCodeHtml(code)!;
    expect(host.textContent).toBe(code);
    const stop = colorNearViewport(host, "json");
    onScreen(chunks().map(target => ({ target, isIntersecting: true })));
    await vi.waitFor(() => expect(coloredChunks()).toEqual([0, 2]));
    stop();
  });

  it("shows text in an unknown language uncoloured", () => {
    host.innerHTML = longCodeHtml("<b>&amp;\r\n".repeat(1000))!;
    expect(host.textContent).toBe("<b>&amp;\n".repeat(1000));
    colorNearViewport(host, "nope")();
    expect(ranges()).toHaveLength(0);
  });

  it("is not used for short code or by browsers that can't do it", () => {
    expect(isLongCode("let a", "ts")).toBe(false);
    vi.stubGlobal("CSS", {});
    expect(isLongCode(TS, "ts")).toBe(false);
    vi.stubGlobal("CSS", { highlights });
  });
});
