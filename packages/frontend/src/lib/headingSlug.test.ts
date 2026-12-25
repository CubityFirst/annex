import { describe, expect, it } from "vitest";
import { findHeadingLine, findHeadingLines } from "./headingSlug";

const doc = (...lines: string[]) => lines.join("\n");

describe("findHeadingLines", () => {
  it("maps every heading to its 1-indexed line", () => {
    const content = doc("# Intro", "text", "", "## Getting  Started!", "###### Deep");
    expect([...findHeadingLines(content)]).toEqual([["intro", 1], ["getting-started", 4], ["deep", 5]]);
  });

  it("keeps the first of several headings with the same slug", () => {
    const lines = findHeadingLines(doc("## Notes", "## Other", "## notes", "## Notes-1"));
    expect(lines.get("notes")).toBe(1);
    // The `-1` id the editor puts on a duplicate is not a lookup key.
    expect(lines.get("notes-1")).toBe(4);
    expect(findHeadingLine(doc("## Notes", "## Notes"), "notes-1")).toBe(-1);
  });

  it("skips frontmatter, and everything when the frontmatter never closes", () => {
    expect([...findHeadingLines(doc("---", "# not a heading", "--- ", "# Real"))]).toEqual([["real", 4]]);
    expect(findHeadingLines(doc("---", "title: x", "# Lost")).size).toBe(0);
    // `---` below the first line is a horizontal rule.
    expect([...findHeadingLines(doc("", "---", "# Kept", "---"))]).toEqual([["kept", 3]]);
  });

  it("finds nothing in CRLF documents, like the pages' outline", () => {
    expect(findHeadingLines("---\r\ntitle: x\r\n---\r\n# One\r\n\r\n## Two\r\n").size).toBe(0);
    // The last line has no line ending, so it is the only one that matches.
    expect([...findHeadingLines("# One\r\n## Two")]).toEqual([["two", 2]]);
  });

  it("counts # lines inside code fences, like the pages' outline does", () => {
    expect([...findHeadingLines(doc("```sh", "# install", "```", "# Install"))]).toEqual([["install", 2]]);
  });

  it("gives headings without any latin letters or digits the empty slug", () => {
    const content = doc("text", "# 日本語", "# Привет", "# 日本 2");
    expect([...findHeadingLines(content)]).toEqual([["", 2], ["2", 4]]);
    expect(findHeadingLine(content, "")).toBe(2);
  });

  it("ignores lines that only look like headings", () => {
    expect(findHeadingLines(doc("#tag", "####### seven", " # indented", "> # quoted", "#", "")).size).toBe(0);
  });
});

describe("findHeadingLine", () => {
  it("returns the line of one heading, or -1", () => {
    expect(findHeadingLine(doc("# A", "## B"), "b")).toBe(2);
    expect(findHeadingLine(doc("# A", "## B"), "c")).toBe(-1);
    expect(findHeadingLine("", "constructor")).toBe(-1);
  });
});
