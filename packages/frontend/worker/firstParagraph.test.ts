import { describe, it, expect } from "vitest";
import { extractFirstParagraph } from "./index";

// Short random texts made only of `pieces`, the same ones on every run.
function randomTexts(pieces: string[], count: number): string[] {
  let seed = 1;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  return Array.from({ length: count }, () =>
    Array.from({ length: 1 + next(12) }, () => pieces[next(pieces.length)]).join(""));
}

describe("extractFirstParagraph", () => {
  // The link patterns written the simple way: right, but slow on long runs.
  const simple = (text: string) => text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|]+)\|?[^\]]*\]\]/g, "$1")
    .trim();

  it("turns links into their text and drops images", () => {
    expect(extractFirstParagraph("# Title\n\n![logo](/l.png) See [the guide](https://x.y), [[Home]] and [[a|b]].\n\nMore"))
      .toBe("See the guide, Home and a.");
  });

  it("matches the simple patterns on any mix of brackets", () => {
    for (const text of randomTexts(["[[", "[", "]", "]]", "](", "(", ")", "![", "|", "a", "b"], 20000)) {
      expect(extractFirstParagraph(text), JSON.stringify(text)).toBe(simple(text));
    }
  });

  it.each(["[", "[[a", "![", "![](", "[a]("])("reads a long run of %s once", (unit) => {
    const text = unit.repeat(200_000 / unit.length);
    const start = performance.now();
    extractFirstParagraph(text);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
