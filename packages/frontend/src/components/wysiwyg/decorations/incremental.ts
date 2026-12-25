import { syntaxTree } from "@codemirror/language";
import type { EditorState, Transaction } from "@codemirror/state";
import type { DecorationSet } from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";
import { rendererCtxFacet } from "../context/rendererCtxFacet";
import { frontmatterPass } from "./block/frontmatter";
import { toHeadingId } from "@/lib/headingSlug";
import type { DecoRange } from "./types";
import { collectDecorations } from "./walker";

// Rebuilding every decoration on each key press costs O(document). Top-level
// markdown blocks don't affect each other's decorations, so only the blocks an
// edit, a cursor move or the background parser touched are rebuilt and the
// rest are carried over. The exceptions - frontmatter and headings, whose ids
// are numbered across the document - fall back to a full rebuild (null).

interface Span { from: number; to: number }

/** First top-level block ending at or after `pos`. */
function blockFrom(tree: Tree, pos: number): SyntaxNode | null {
  return tree.topNode.childAfter(pos - 1);
}

const lineStart = (state: EditorState, pos: number) => state.doc.lineAt(pos).from;

/** Start of the block at `pos`, or of the one before it, whose end the text at `pos` can decide. */
function regionStart(state: EditorState, pos: number): number {
  const start = lineStart(state, pos);
  const at = blockFrom(syntaxTree(state), start);
  const block = at && at.from <= pos ? at : null;
  const prev = block ? block.prevSibling : syntaxTree(state).topNode.childBefore(start);
  return Math.min(start, prev ? lineStart(state, prev.from) : 0);
}

/** Start of the first block after `pos` that is the same in both trees, else null. */
function resync(tr: Transaction, pos: number, delta: number): number | null {
  const oldTree = syntaxTree(tr.startState);
  let next = blockFrom(syntaxTree(tr.state), pos + 1);
  while (next && next.from <= pos) next = next.nextSibling;
  let old = next && blockFrom(oldTree, next.from - delta);
  while (next && old) {
    const from = next.from - delta;
    if (old.from === from) {
      // The last block of an unfinished parse may still grow.
      if (old.type === next.type && old.to === next.to - delta && old.nextSibling && next.nextSibling) {
        return lineStart(tr.state, next.from);
      }
      next = next.nextSibling;
      old = old.nextSibling;
    } else if (old.from < from) old = old.nextSibling;
    else next = next.nextSibling;
  }
  return null;
}

/** The blocks whose lines a selection touches (or that surround it), whose markdown it reveals. */
function revealedSpan(state: EditorState, sel: Span, end: number): Span {
  const tree = syntaxTree(state);
  const from = lineStart(state, sel.from);
  const to = state.doc.lineAt(sel.to).to;
  let next = blockFrom(tree, from);
  const first = next && next.from <= from ? next : next ? next.prevSibling : tree.topNode.lastChild;
  while (next && next.from <= to) next = next.nextSibling;
  return { from: first ? lineStart(state, first.from) : 0, to: next ? lineStart(state, next.from) : end };
}

const CONTAINERS = new Set(["Document", "Blockquote", "BulletList", "OrderedList", "ListItem"]);

/** Ids (before numbering) of the headings from `from` up to `to`. */
function headingSlugs(state: EditorState, from: number, to: number): string[] {
  const slugs: string[] = [];
  syntaxTree(state).iterate({
    from,
    to: Math.min(to, state.doc.length),
    enter: (n) => {
      if (CONTAINERS.has(n.name)) return;
      if (n.name.startsWith("ATXHeading") && n.from >= from && n.from < to) {
        slugs.push(toHeadingId(state.doc.sliceString(n.from, n.to)));
      }
      return false;
    },
  });
  return slugs;
}

/** How often each heading id was used before the region, read off the ids its headings had. */
function countsFromIds(old: DecorationSet, slugs: string[], from: number, to: number): Map<string, number> {
  const counts = new Map<string, number>();
  let i = 0;
  const named = slugs.filter(Boolean);
  old.between(from, to, (a, _b, deco) => {
    const id = (deco.spec as { attributes?: { id?: string } }).attributes?.id;
    if (id === undefined || a < from || a >= to) return;
    const slug = named[i++]!;
    if (!counts.has(slug)) counts.set(slug, id === slug ? 0 : Number(id.slice(slug.length + 1)));
  });
  return counts;
}

/** The decorations after `tr`, or null when they have to be built from scratch. */
export function updateDecorations(old: DecorationSet, tr: Transaction): DecorationSet | null {
  const { startState, state, changes } = tr;
  const ctx = state.facet(rendererCtxFacet);
  const reveal = ctx.revealOnCursor !== false;
  const oldTree = syntaxTree(startState);
  const newTree = syntaxTree(state);
  const end = state.doc.length + 1;
  const spans: Span[] = [];

  if (tr.docChanged) {
    let fromA = Infinity, toA = 0, fromB = Infinity, toB = 0;
    changes.iterChangedRanges((a, b, c, d) => {
      fromA = Math.min(fromA, a); toA = Math.max(toA, b);
      fromB = Math.min(fromB, c); toB = Math.max(toB, d);
    });
    // Text before the change is the same in both documents, so an old block
    // reaching into it starts at the same place in the new one.
    const from = Math.min(regionStart(state, fromB), regionStart(startState, fromA));
    spans.push({ from, to: resync(tr, state.doc.lineAt(toB).to, toB - toA) ?? end });
  } else if (oldTree !== newTree) {
    const last = oldTree.topNode.lastChild;
    spans.push({ from: last ? regionStart(state, last.from) : 0, to: end });
  }
  if (reveal && (tr.selection || tr.docChanged)) {
    const before = startState.selection.main;
    for (const sel of [{ from: changes.mapPos(before.from, -1), to: changes.mapPos(before.to, 1) }, state.selection.main]) {
      spans.push(revealedSpan(state, sel, end));
    }
  }

  // Overlapping or adjoining spans become one, so no block is built twice.
  spans.sort((a, b) => a.from - b.from);
  const merged: Span[] = [];
  for (const s of spans) {
    const prev = merged.at(-1);
    if (prev && s.from <= prev.to) prev.to = Math.max(prev.to, s.to);
    else merged.push({ ...s });
  }
  if (merged.length === 0) return old;

  const fmDecos: DecoRange[] = [];
  const fm = frontmatterPass(state, state.selection.main, reveal, ctx, fmDecos);
  const oldFm = frontmatterPass(startState, startState.selection.main, reveal, ctx, []);
  if ((fm || oldFm) && merged[0]!.from <= Math.max(fm?.to ?? 0, oldFm ? changes.mapPos(oldFm.to, 1) : 0)) return null;

  // Drop the old ranges before mapping: inside an edit, mapping can leave
  // ranges out of order.
  let next = old;
  const added: DecoRange[] = [];
  const back = changes.invertedDesc;
  for (const { from, to } of merged) {
    const oldFrom = back.mapPos(from, -1);
    const oldTo = to >= end ? startState.doc.length + 1 : back.mapPos(to, 1);
    const slugs = headingSlugs(state, from, to);
    let counts = new Map<string, number>();
    const oldSlugs = headingSlugs(startState, oldFrom, oldTo);
    if (slugs.join("\n") === oldSlugs.join("\n")) {
      counts = countsFromIds(old, slugs, oldFrom, oldTo);
    } else if (to >= end) {
      for (const slug of headingSlugs(state, fm?.to ?? 0, from)) counts.set(slug, (counts.get(slug) ?? 0) + 1);
    } else {
      return null; // headings further down may need new numbers
    }
    collectDecorations(state, added, null, { from, to: Math.min(to - 1, state.doc.length) }, counts);
    next = next.update({
      filterFrom: oldFrom,
      filterTo: Math.min(oldTo, startState.doc.length),
      filter: (a, b) => a >= oldTo || b < oldFrom,
    });
  }
  return next.map(changes).update({ add: added, sort: true });
}
