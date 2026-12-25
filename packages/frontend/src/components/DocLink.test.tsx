import { describe, it, expect } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { makeDocLink } from "./DocLink";
import { rendererCtxFacet } from "./wysiwyg/context/rendererCtxFacet";
import { parseWikilink, WikilinkWidget } from "./wysiwyg/widgets/WikilinkWidget";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Published pages and custom domains pass no loaded flags: for them the lists
// are always complete, so a missing document is struck through at once.
describe("a missing document when no loaded flags are given", () => {
  const lists = { docs: [], folders: [], buildUrl: (id: string) => `/s/site/${id}` };

  it.each(["Gone", "Guide/Gone"])("strikes through [[%s]] in rendered markdown", title => {
    const DocLink = makeDocLink(lists);
    render(<MemoryRouter><DocLink href={`doc://${encodeURIComponent(title)}`}>{title}</DocLink></MemoryRouter>);
    expect(screen.getByTitle(`Document not found: "${title}"`)).toHaveClass("line-through");
  });

  it.each(["Gone", "Guide/Gone"])("strikes through [[%s]] in the editor", async title => {
    const view = new EditorView({
      state: EditorState.create({ extensions: rendererCtxFacet.of({ isPublic: true, ...lists }) }),
    });
    const widget = new WikilinkWidget(parseWikilink(title)!);
    let dom!: HTMLElement;
    await act(async () => { dom = widget.toDOM(view); });
    expect(dom.querySelector(".cm-wikilink-broken")).toHaveAttribute("title", `Document not found: "${title}"`);
    await act(async () => { widget.destroy(dom); });
    view.destroy();
  });
});
