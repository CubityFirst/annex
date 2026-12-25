// Loads the Shiki highlighter with the first code block, and each language with
// the first block written in it. codeToHtml() is synchronous after that, so
// later blocks in the same language highlight with no delay.
//
// Uses Shiki's JavaScript RegExp engine rather than the default WASM
// (oniguruma) engine: it skips the ~1MB WASM fetch + compile/instantiate, so
// the highlighter is ready far sooner on page load (shrinking the brief
// plain→highlighted flash) and adds no WASM to the bundle. `forgiving: true`
// makes the engine fall back instead of throwing on the rare grammar pattern
// it can't translate to native RegExp, so highlighting never hard-fails.
//
// Imports come from shiki/core plus one module per language, never from "shiki"
// itself: that entry references every grammar and theme it ships, so the build
// emitted ~280 extra chunks (11 MB) that the service worker then precached.

import type { HighlighterCore, LanguageInput } from "shiki/core";

let _highlighter: HighlighterCore | null = null;

// Light + dark variants of one theme: codeToHtml emits the light colour inline
// plus a --shiki-dark variable, and index.css swaps to it under .dark.
const CODE_THEMES = { light: "vitesse-light", dark: "vitesse-dark" } as const;

// Vitesse's muted tokens (comments, punctuation, the translucent quote/key
// marks) sit around 2-3.5:1 on our card surfaces. Same hues, nudged until each
// clears WCAG AA 4.5:1 - dark values checked against #212121 (lighter than the
// dark card, so conservative), light ones against white.
const COLOR_REPLACEMENTS = {
  "vitesse-dark": {
    "#758575dd": "#849484", // comments (was 3.5-3.8:1)
    "#666666": "#8c8c8c", // brackets, delimiters
    "#c98a7d77": "#a6837c", // string quotes
    "#b8a96577": "#978c60", // property-key quotes
    "#6872ab": "#8189ba", // type identifiers, regexp classes
    "#4d9375": "#529a7b", // HTML tags
    "#c4704f": "#c87757", // regexps
  },
  "vitesse-light": {
    "#a0ada0": "#677767", // comments (was 2.3:1)
    "#999999": "#737373", // brackets, delimiters
    "#59873a": "#527d36", // entity names
    "#b56959": "#ab5d4c", // strings
    "#b5695977": "#ab5d4c", // string quotes
    "#99841877": "#7c7136", // property-key quotes
    "#998418": "#827013", // support
    "#b07d48": "#956a3d", // attribute names
    "#2e8f82": "#297e73", // primitive types
    "#bda437": "#837226", // regexp escapes
    "#e36209": "#bd5208", // markup.changed
    "#393a3490": "#72736f", // markdown link URLs
  },
};

export const highlightOptions = { themes: CODE_THEMES, defaultColor: "light", colorReplacements: COLOR_REPLACEMENTS } as const;

/** Highlighted HTML for a code block, or null until the highlighter is ready. */
export function highlightCode(code: string, lang: string): string | null {
  const h = _highlighter;
  if (!h || !canHighlight(lang)) return null;
  try {
    return h.codeToHtml(code, { lang, ...highlightOptions });
  } catch {
    // Unknown language - fall back to plain text.
    return h.codeToHtml(code, { lang: "text", ...highlightOptions });
  }
}

type Grammar = { default: LanguageInput };
const GRAMMARS: Record<string, () => Promise<Grammar>> = {
  typescript: () => import("shiki/langs/typescript.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  bash: () => import("shiki/langs/bash.mjs"),
  powershell: () => import("shiki/langs/powershell.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  scss: () => import("shiki/langs/scss.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  graphql: () => import("shiki/langs/graphql.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  mdx: () => import("shiki/langs/mdx.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
};
// Other names people write after the fence.
const ALIASES: Record<string, string> = {
  ts: "typescript", js: "javascript", py: "python", rs: "rust", "c++": "cpp", glsl: "cpp", regex: "cpp", regexp: "cpp", "cpp-macro": "cpp",
  "c#": "csharp", cs: "csharp", shellscript: "bash", sh: "bash", shell: "bash", zsh: "bash", ps: "powershell", ps1: "powershell",
  yml: "yaml", gql: "graphql", md: "markdown",
};
const grammarFor = (lang: string): string | null => {
  const name = Object.hasOwn(ALIASES, lang) ? ALIASES[lang] : lang;
  return Object.hasOwn(GRAMMARS, name) ? name : null;
};

const loaded = new Set<string>();
const loading = new Map<string, Promise<void>>();

/** Whether `lang` can be coloured now (an unknown language is shown plain). */
export function canHighlight(lang: string): boolean {
  const name = grammarFor(lang);
  return _highlighter !== null && (name === null || loaded.has(name));
}

// Code blocks inside these can be in any language, and Shiki colours them only
// if that language is loaded too.
const NESTS_ANY = new Set(["markdown", "mdx"]);

/** Load what `lang` needs. Rejects if it can't be fetched; the next call tries again. */
export function loadHighlighter(lang: string): Promise<void> {
  const name = grammarFor(lang) ?? "text";
  let p = loading.get(name);
  if (!p) {
    const names = NESTS_ANY.has(name) ? Object.keys(GRAMMARS) : name === "text" ? [] : [name];
    p = Promise.all([core(), ...names.map(n => GRAMMARS[n]())]).then(async ([h, ...grammars]) => {
      await h.loadLanguage(...grammars.map(g => g.default));
      for (const n of names) loaded.add(n);
    });
    p.catch(() => loading.delete(name));
    loading.set(name, p);
  }
  return p;
}

let corePromise: Promise<HighlighterCore> | null = null;
function core(): Promise<HighlighterCore> {
  corePromise ??= Promise.all([import("shiki/core"), import("shiki/engine/javascript")]).then(([{ createHighlighterCore }, { createJavaScriptRegexEngine }]) =>
    createHighlighterCore({
      themes: [import("shiki/themes/vitesse-light.mjs"), import("shiki/themes/vitesse-dark.mjs")],
      langs: [],
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    })).then(h => (_highlighter = h));
  corePromise.catch(() => { corePromise = null; });
  return corePromise;
}

export function getHighlighter(): HighlighterCore | null {
  return _highlighter;
}
