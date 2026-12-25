/// <reference types="node" />
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect } from "vitest";

// Vitest runs with the package root as cwd.
const read = (file: string) => readFileSync(resolve(process.cwd(), file), "utf8");

const faces = [...read("src/styles/dm-fonts.css").matchAll(/@font-face \{([^}]*)\}/g)].map(([, body]) => {
  const get = (name: string) => new RegExp(`\\b${name}: ([^;]+);`).exec(body)?.[1] ?? "";
  const [min, max = min] = get("font-weight").split(" ").map(Number);
  return {
    family: get("font-family").replaceAll('"', ""),
    style: get("font-style"),
    min,
    max,
    display: get("font-display"),
    file: /url\("([^"]+)"\)/.exec(get("src"))?.[1] ?? "",
    subset: get("unicode-range").startsWith("U+0000-00FF") ? "latin" : "latin-ext",
  };
});

describe("DM Sans and DM Mono", () => {
  it("index.html loads no stylesheet or script from another server", () => {
    // Any of these would hold up the first paint for as long as that server takes.
    const tags = read("index.html").match(/<(?:link|script)\b[^>]*>/g) ?? [];
    expect(tags.length).toBeGreaterThan(0);
    expect(tags.filter(tag => /(?:href|src)="(?:https?:)?\/\//.test(tag))).toEqual([]);
  });

  it("every font file exists and swaps in without hiding text", () => {
    expect(faces).toHaveLength(14);
    for (const face of faces) {
      expect(existsSync(resolve(process.cwd(), `public${face.file}`)), face.file).toBe(true);
      expect(face.display).toBe("swap");
    }
  });

  it.each([
    ["DM Sans", "normal", [300, 400, 500, 600, 700]],
    ["DM Sans", "italic", [300, 400, 500, 700]],
    ["DM Mono", "normal", [400, 500]],
    ["DM Mono", "italic", [400]],
  ] as const)("%s %s has every weight in both subsets", (family, style, weights) => {
    for (const subset of ["latin", "latin-ext"]) {
      for (const weight of weights) {
        const match = faces.filter(f => f.family === family && f.style === style && f.subset === subset && f.min <= weight && weight <= f.max);
        expect(match, `${family} ${style} ${weight} ${subset}`).toHaveLength(1);
      }
    }
  });

  it("keeps in-between weights bold (650 headings, 600 italics)", () => {
    const covers = (style: string, weight: number) =>
      faces.some(f => f.family === "DM Sans" && f.style === style && f.min <= weight && weight <= f.max);
    expect(covers("normal", 650)).toBe(false);
    expect(covers("italic", 600)).toBe(false);
  });
});
