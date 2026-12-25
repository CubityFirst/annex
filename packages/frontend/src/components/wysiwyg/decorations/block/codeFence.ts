import { Decoration, type WidgetType } from "@codemirror/view";
import { cursorTouches, type Visitor } from "../types";
import { eachLine } from "../helpers";
import { CodeFenceWidget } from "../../widgets/CodeFenceWidget";
import { MermaidWidget } from "../../widgets/MermaidWidget";
import { ExcalidrawEmbedWidget } from "../../widgets/ExcalidrawEmbedWidget";
import { FileEmbedWidget } from "../../widgets/FileEmbedWidget";
import { JuxtaposeWidget } from "../../widgets/JuxtaposeWidget";
import { parseJuxtapose } from "@/lib/juxtapose";

export const visitCodeFence: Visitor = ({ node, state, sel, reveal, decos }) => {
  const startLine = state.doc.lineAt(node.from);
  const endLine = state.doc.lineAt(node.to);
  const cursorIn = reveal && cursorTouches(sel, node.from, node.to);

  if (cursorIn) {
    // Cursor inside - show raw lines so the user can edit. Each line gets
    // monospace + tinted bg so it reads as code while editing.
    eachLine(state, node, (line) => {
      const classes = [
        "cm-code-line",
        line.number === startLine.number ? "cm-code-line--first" : "",
        line.number === endLine.number ? "cm-code-line--last" : "",
      ].filter(Boolean).join(" ");
      decos.push(Decoration.line({ class: classes }).range(line.from));
    });
    return;
  }

  // Cursor outside - render Shiki-highlighted widget for the whole block.
  // The language is the FIRST word of the info string, lowercased - trailing
  // meta (```js title=x) must not break Shiki or the special-fence matches.
  let lang = "text";
  const codeParts: string[] = [];
  let cur = node.node.firstChild;
  while (cur) {
    if (cur.name === "CodeInfo") {
      const info = state.doc.sliceString(cur.from, cur.to).trim();
      lang = info.split(/\s+/)[0]!.toLowerCase() || "text";
    } else if (cur.name === "CodeText") {
      // A fence inside a blockquote/callout emits one CodeText node PER LINE
      // (each slice keeps its trailing newline; the quote markers sit between
      // them as QuoteMark siblings). Concatenating every slice reconstructs
      // the full code for both the quoted and the plain single-node case.
      codeParts.push(state.doc.sliceString(cur.from, cur.to));
    }
    cur = cur.nextSibling;
  }
  const code = codeParts.join("");

  const fileId = code.trim();
  let widget: WidgetType | null = null;
  if (lang === "juxtapose") {
    // A before/after image comparison slider, not code. Reading mode
    // (reveal === false) gets the interactive draggable widget; editing mode
    // gets a static preview that reveals the raw block on click. An unparseable
    // block falls through to normal code-fence rendering.
    const cfg = parseJuxtapose(code);
    if (cfg) widget = new JuxtaposeWidget(cfg, !reveal);
  } else if (lang === "excalidraw" && fileId) {
    // The body is a drawing's file id: embed it as a live read-only canvas. An
    // empty body stays a code fence, so a half-typed block still reads as code.
    widget = new ExcalidrawEmbedWidget(fileId);
  } else if (lang === "file" && fileId) {
    // The body is a stored file's id: a download card (icon + name + size +
    // Download button). An empty body stays a code fence here too.
    widget = new FileEmbedWidget(fileId);
  } else if (lang === "mermaid") {
    // Renders an async SVG diagram (React); everything else is static
    // highlighted HTML and uses the lightweight plain-DOM widget.
    widget = new MermaidWidget(code);
  }

  decos.push(
    Decoration.replace({
      widget: widget ?? new CodeFenceWidget(lang, code),
      block: true,
    }).range(startLine.from, endLine.to),
  );
};
