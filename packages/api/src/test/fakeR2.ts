// In-memory R2 bucket covering what the delete helpers use: paged prefix list +
// array delete.
export class FakeR2 {
  keys: Set<string>;
  constructor(keys: string[] = []) { this.keys = new Set(keys); }
  async list({ prefix, cursor }: { prefix: string; cursor?: string }) {
    // Page size 2 so a prefix sweep must follow the cursor. Like R2's, the
    // cursor resumes after the last key returned, so deletes between pages
    // don't shift it.
    const all = [...this.keys].filter(k => k.startsWith(prefix) && (cursor === undefined || k > cursor)).sort();
    const page = all.slice(0, 2);
    const truncated = all.length > 2;
    return { objects: page.map(key => ({ key })), truncated, cursor: truncated ? page[page.length - 1] : undefined, delimitedPrefixes: [] };
  }
  async delete(keys: string | string[]) {
    for (const k of Array.isArray(keys) ? keys : [keys]) this.keys.delete(k);
  }
}
