import { Decoration } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { cursorTouches, type Visitor, type VisitorArgs } from "../types";
import type { MarkRange } from "../helpers";
import { LinkWidget } from "../../widgets/LinkWidget";

// Block `javascript:`, `data:`, `vbscript:`, etc. URL parsing is robust to
// percent-encoded scheme delimiters and case tricks; entity-encoded payloads
// have invalid scheme characters and parse as relative.
export function sanitizeHref(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed, "https://placeholder.invalid/");
    const protocol = parsed.protocol.toLowerCase();
    if (
      protocol === "http:" ||
      protocol === "https:" ||
      protocol === "mailto:" ||
      protocol === "tel:"
    ) {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
}

// Collect the ranges of nested inline MARKUP inside a link's text so the
// rendered widget shows "bold link" instead of "**bold** link". Pragmatic
// subset: emphasis / strike / code marks are dropped, escapes lose their
// backslash, and a nested image contributes only its alt text. The remaining
// text renders unstyled inside the LinkWidget (styling nested constructs
// would need a richer widget) - but no literal markers leak through.
function collectMarkupStrips(parent: SyntaxNode, out: MarkRange[]): void {
  for (let c = parent.firstChild; c; c = c.nextSibling) {
    switch (c.name) {
      case "EmphasisMark":
      case "CodeMark":
      case "StrikethroughMark":
      case "LinkMark":
        out.push({ from: c.from, to: c.to });
        continue;
      case "Escape":
        out.push({ from: c.from, to: c.from + 1 });
        continue;
      case "Image": {
        // Keep only the alt text: strip everything before it ("![") and
        // everything after it ("](url)").
        const [open, close] = c.getChildren("LinkMark");
        if (open && close) out.push({ from: c.from, to: open.to }, { from: close.from, to: c.to });
        continue;
      }
      default:
        collectMarkupStrips(c, out);
    }
  }
}

function stripRanges(state: VisitorArgs["state"], from: number, to: number, strips: MarkRange[]): string {
  const relevant = strips
    .filter((s) => s.from < to && s.to > from)
    .sort((a, b) => a.from - b.from);
  let text = "";
  let pos = from;
  for (const s of relevant) {
    if (s.from > pos) text += state.doc.sliceString(pos, s.from);
    pos = Math.max(pos, Math.min(s.to, to));
  }
  if (pos < to) text += state.doc.sliceString(pos, to);
  return text;
}

export const visitLink: Visitor = ({ node, state, sel, reveal, decos }) => {
  // Walk children to extract the text range and URL. Bail out if this isn't
  // a complete `[text](url)` - Lezer also marks `[text]` (without url) as a
  // Link node, and we don't want to underline plain bracketed text.
  const parent = node.node;
  const [open, close] = parent.getChildren("LinkMark");
  // The LAST URL child: a bare autolink inside the link text is one too.
  const urlNode = parent.getChildren("URL").at(-1);
  if (!urlNode) return false; // partial / shortcut reference - leave as plain text

  const cursorOn = reveal && cursorTouches(sel, node.from, node.to);
  if (cursorOn) {
    decos.push(Decoration.mark({ class: "cm-link-source" }).range(node.from, node.to));
    return false;
  }

  if (!open || !close || close.from <= open.to) return false;

  // Nested markup inside the link text ([**bold** link](url)) must not leak
  // literal markers into the widget - strip them from the display text.
  const strips: MarkRange[] = [];
  collectMarkupStrips(parent, strips);
  const text = stripRanges(state, open.to, close.from, strips);
  if (!text) return false;

  const safeHref = sanitizeHref(state.doc.sliceString(urlNode.from, urlNode.to));
  if (safeHref === null) return false; // unsafe scheme - leave raw markdown visible

  decos.push(
    Decoration.replace({ widget: new LinkWidget({ text, href: safeHref }) }).range(node.from, node.to),
  );
  return false;
};

// GFM autolinks lack an explicit scheme for `www.…` and email forms - give
// them one so the anchor doesn't resolve as a relative in-app path.
function autolinkHref(url: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
  if (url.includes("@")) return `mailto:${url}`;
  return `https://${url}`;
}

// Shared by both autolink forms: `node` is the range to replace, `urlNode` the
// URL text inside it.
function renderBareUrl({ node, state, sel, reveal, decos }: VisitorArgs, urlNode: MarkRange): false {
  if (reveal && cursorTouches(sel, node.from, node.to)) {
    decos.push(Decoration.mark({ class: "cm-link-source" }).range(node.from, node.to));
    return false;
  }
  const url = state.doc.sliceString(urlNode.from, urlNode.to);
  const safeHref = sanitizeHref(autolinkHref(url));
  if (safeHref !== null) {
    decos.push(
      Decoration.replace({ widget: new LinkWidget({ text: url, href: safeHref }) }).range(node.from, node.to),
    );
  }
  return false;
}

// Bare autolinks: GFM emits a URL node directly in inline content for
// `https://…` / `www.…` text. URL nodes inside Link / Image / Autolink are
// owned by those visitors.
export const visitUrl: Visitor = (args) => {
  const parentName = args.node.node.parent?.name;
  if (parentName === "Link" || parentName === "Image" || parentName === "Autolink") return false;
  return renderBareUrl(args, args.node);
};

// Angle-bracketed autolinks (`<https://…>`, `<user@host>`): replace the whole
// node so the brackets disappear with the markup.
export const visitAutolink: Visitor = (args) => {
  const urlNode = args.node.node.getChild("URL");
  return urlNode ? renderBareUrl(args, urlNode) : false;
};
