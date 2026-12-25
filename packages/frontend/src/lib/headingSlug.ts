export function toHeadingId(text: string): string {
  return text.toLowerCase().replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, "-");
}

/**
 * Map every heading slug to its 1-indexed line number, in one pass. When
 * several headings share a slug the first one wins.
 * Parses the raw markdown text directly so it's robust against:
 *   - CodeMirror viewport virtualisation (the line may not be in the DOM)
 *   - Lezer parse failures (the heading may not have its ATXHeading tag)
 */
export function findHeadingLines(content: string): Map<string, number> {
  const found = new Map<string, number>();
  const lines = content.split("\n");
  let inFrontmatter = false;
  let frontmatterDone = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && line.trimEnd() === "---") { inFrontmatter = true; continue; }
    if (inFrontmatter && !frontmatterDone) {
      if (line.trimEnd() === "---") { inFrontmatter = false; frontmatterDone = true; }
      continue;
    }
    const m = line.match(/^(#{1,6})\s+(.+)$/);
    if (!m) continue;
    const id = toHeadingId(m[2].trim());
    if (!found.has(id)) found.set(id, i + 1);
  }
  return found;
}

/**
 * Find the line number of the heading whose slug matches `hash`, or -1. To
 * look up several headings, call findHeadingLines once instead.
 */
export function findHeadingLine(content: string, hash: string): number {
  return findHeadingLines(content).get(hash) ?? -1;
}
