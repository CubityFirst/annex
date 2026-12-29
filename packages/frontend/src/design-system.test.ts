import { describe, expect, it } from "vitest";

// Keeps call sites on the shared vocabulary in DESIGN.md. Each rule names what
// to use instead; if a rule is wrong for a new case, change DESIGN.md first.
const sources = import.meta.glob<string>(["./**/*.tsx", "!./**/*.test.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
});

const RULES: { name: string; pattern: RegExp; use: string; allow?: string[] }[] = [
  {
    name: "hand-rolled focus ring",
    pattern: /focus-visible:ring-(?:1|2|\[3px\])(?![\w-])/,
    use: "focus-ring, focus-ring-inset or focus-field",
    // An offset radio dot and the hairline split handle.
    allow: ["./pages/UserSettingsPage.tsx", "./components/ui/resizable.tsx"],
  },
  {
    name: "hand-rolled panel",
    pattern: /rounded-(?:md|lg) border border-border bg-card(?![/\w])/,
    use: "panel or panel-list",
    // Inline code and reference samples are prose, not panels.
    allow: ["./components/CodeBlock.tsx", "./components/MermaidDiagram.tsx", "./pages/DocPage.tsx"],
  },
  {
    name: "hand-rolled empty state",
    pattern: /border-dashed border-border px-6 py-10/,
    use: "<EmptyState>",
  },
  {
    name: "hand-rolled page title",
    pattern: /text-\[1\.75rem\]/,
    use: "<PageHeader> or PAGE_TITLE",
    allow: ["./components/ui/page-header.tsx"],
  },
  {
    name: "hand-rolled uppercase label",
    pattern: /uppercase tracking-/,
    use: "<SectionLabel> or SECTION_LABEL",
    // The tagline on the sign-in page, and the Premium badge.
    allow: [
      "./components/ui/section-label.tsx",
      "./components/AuthForm.tsx",
      "./pages/SiteSettingsPage.tsx",
    ],
  },
  {
    // Greys come from tokens, so text stays readable on every theme's surfaces.
    name: "raw grey",
    pattern: /(?:text|bg|border)-(?:zinc|gray|slate|neutral|stone)-\d/,
    use: "a token such as text-muted-foreground or border-border",
    // Callout tints and inline code, which are part of the document palette.
    allow: ["./components/Callout.tsx", "./components/CodeBlock.tsx"],
  },
  {
    name: "second spinner",
    pattern: /\bLoader2\b|\bLoaderCircle\b/,
    use: "<Spinner>",
    allow: ["./components/ui/spinner.tsx"],
  },
  {
    name: "off-weight icon",
    pattern: /strokeWidth=\{(?!2\})[\d.]+\}/,
    use: "the default 2px stroke",
  },
  {
    name: "text below 11px",
    pattern: /text-\[(?:[1-9]|10)px\]/,
    use: "text-[11px] or larger",
  },
];

describe("design system", () => {
  it("scans the app source", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(80);
  });

  it.each(RULES)("no $name (use $use)", ({ pattern, allow = [] }) => {
    const hits = Object.entries(sources)
      .filter(([file]) => !allow.includes(file))
      .flatMap(([file, text]) =>
        text.split("\n").flatMap((line, i) => (pattern.test(line) ? [`${file}:${i + 1}`] : [])),
      );
    expect(hits).toEqual([]);
  });
});
