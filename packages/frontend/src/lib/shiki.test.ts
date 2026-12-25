import { describe, it, expect, beforeEach, vi } from "vitest";

const SAMPLES: Record<string, string> = {
  ts: "const a: number = 1; // one",
  html: "<style>a { color: red }</style><script>const b = `x${1}`</script>",
  cpp: "#include <regex>\nauto r = std::regex(R\"(a+)\");",
  graphql: "query { user(id: 1) { name } }",
  md: "# Title\n\n```python\ndef f(): return 1\n```\n\n```toml\na = 1\n```\n\n```sh\necho $HOME\n```",
  mdx: "import A from './a'\n\n<A b={1} />\n\n```rust\nfn main() {}\n```",
};

// The first highlight compiles the grammar, and Shiki stops colouring a line
// after 0.5 s, which a busy machine can reach. The second has nothing to compile.
function colour(shiki: typeof import("./shiki"), lang: string) {
  shiki.highlightCode(SAMPLES[lang], lang);
  return shiki.highlightCode(SAMPLES[lang], lang);
}

// Each test starts with nothing loaded, like a page that was just opened.
beforeEach(() => { vi.resetModules(); });

describe("loading languages when they are used", () => {
  it.each(Object.keys(SAMPLES))("colours %s the same as with every language loaded", async lang => {
    const alone = await import("./shiki");
    await alone.loadHighlighter(lang);
    const html = colour(alone, lang);
    vi.resetModules();
    const all = await import("./shiki");
    await all.loadHighlighter("mdx");
    expect(html).toBe(colour(all, lang));
    expect(html).toContain("--shiki-dark");
  }, 30_000);

  it("loads only the language asked for", async () => {
    const { loadHighlighter, canHighlight, getHighlighter } = await import("./shiki");
    expect(canHighlight("ts")).toBe(false);
    await loadHighlighter("ts");
    expect(canHighlight("typescript")).toBe(true);
    expect(canHighlight("python")).toBe(false);
    expect(getHighlighter()!.getLoadedLanguages()).not.toContain("python");
  }, 30_000);

  it("knows every name the languages go by", async () => {
    const all = await import("./shiki");
    await all.loadHighlighter("mdx");
    const names = all.getHighlighter()!.getLoadedLanguages();
    vi.resetModules();
    const { loadHighlighter, canHighlight } = await import("./shiki");
    await loadHighlighter("text");
    // One it didn't know would count as plain text, and so as ready.
    expect(names.filter(canHighlight)).toEqual([]);
  }, 30_000);

  it("shows an unknown language as plain text", async () => {
    const { loadHighlighter, canHighlight, highlightCode } = await import("./shiki");
    for (const lang of ["nonsense", "constructor", ""]) {
      await loadHighlighter(lang);
      expect(canHighlight(lang)).toBe(true);
      expect(highlightCode("a < b", lang)).toContain("a &#x3C; b");
    }
  }, 30_000);
});
