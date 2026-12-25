import { FM_REGEX } from "../../../api/src/lib/frontmatter";

export { parseFrontmatter } from "../../../api/src/lib/frontmatter";

// Insert, replace, or (when value is null) remove a single scalar key in the
// content's YAML frontmatter block, returning the new content. Creates a
// frontmatter block if none exists and a value is given; drops the block
// entirely if removing its last key. Used by the header-image upload control to
// persist `cover:` without round-tripping through the editor. Only safe for
// simple scalar keys (no nested/list values) - which is all `cover` ever needs.
export function setFrontmatterKey(content: string, key: string, value: string | null): string {
  const match = content.match(FM_REGEX);
  const line = `${key}: ${value}`;
  if (!match) {
    return value === null ? content : `---\n${line}\n---\n\n${content}`;
  }
  const keyRe = new RegExp(`^\\s*${key}\\s*:`);
  const kept = match[1].split(/\r?\n/).filter(l => !keyRe.test(l));
  if (value !== null) kept.push(line);
  const body = content.slice(match[0].length);
  if (kept.length === 0) {
    // Removed the only key - drop the now-empty frontmatter block.
    return body.replace(/^\r?\n/, "");
  }
  return `---\n${kept.join("\n")}\n---\n${body}`;
}
