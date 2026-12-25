import { describe, it, expect, afterEach, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { WysiwygEditor } from "./WysiwygEditor";
import { trackedRangesField } from "./commands/trackedRanges";

afterEach(cleanup);

function mount(value: string, mode: "reading" | "editing" | "raw" = "editing") {
  const { container } = render(<WysiwygEditor mode={mode} value={value} />);
  const view = EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
  const select = (anchor: number, head = anchor) => act(() => view.dispatch({ selection: { anchor, head } }));
  return { container, view, select, doc: () => view.state.doc.toString(), sel: () => view.state.selection.main };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("toolbar commands", () => {
  it.each([
    [/^Bold/, "**word**"],
    [/^Italic/, "*word*"],
    ["Bullet list", "- word"],
    ["Numbered list", "1. word"],
    ["Task list", "- [ ] word"],
    ["Blockquote", "> word"],
    ["Horizontal rule", "word\n\n---\n"],
    ["Code fence", "word\n\n```\n\n```\n"],
  ])("%s edits the document and focuses the editor", (name, expected) => {
    const { doc, select, view } = mount("word", "raw");
    select(0, 4);
    const focus = vi.spyOn(view, "focus");
    fireEvent.click(button(name));
    expect(doc()).toBe(expected);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("undoes and redoes", () => {
    const { doc, select } = mount("word", "raw");
    select(0, 4);
    fireEvent.click(button(/^Bold/));
    fireEvent.click(button(/^Undo/));
    expect(doc()).toBe("word");
    fireEvent.click(button(/^Redo/));
    expect(doc()).toBe("**word**");
  });

  it("inserts a table of the picked size", async () => {
    const { doc } = mount("", "raw");
    fireEvent.click(button("Insert table"));
    fireEvent.click(await screen.findByRole("button", { name: "Insert 2×1 table" }));
    expect(doc()).toBe("| Col 1 | Col 2 |\n| --- | --- |\n|     |     |\n");
  });
});

describe("insert dialogs", () => {
  it("link: prefills the selection and splices at its position after later edits", async () => {
    const { doc, select, sel, view } = mount("see here now", "raw");
    select(4, 8);
    fireEvent.click(button(/^Insert link/));
    await screen.findByRole("dialog", { name: "Create link" });
    expect(screen.getByLabelText<HTMLInputElement>("Text").value).toBe("here");
    expect(document.activeElement).toBe(screen.getByLabelText("URL"));

    // An edit that lands while the dialog is open shifts the target range.
    act(() => view.dispatch({ changes: { from: 0, insert: "Oh, " } }));
    type("URL", " /doc ");
    fireEvent.click(button("Insert"));

    expect(doc()).toBe("Oh, see [here](/doc) now");
    expect(sel().head).toBe("Oh, see [here](/doc)".length);
    expect(view.state.field(trackedRangesField)).toEqual([]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("link: focuses the text field without a selection and falls back to the URL as text", async () => {
    const { doc } = mount("", "raw");
    fireEvent.click(button(/^Insert link/));
    await screen.findByRole("dialog", { name: "Create link" });
    expect(document.activeElement).toBe(screen.getByLabelText("Text"));
    expect((button("Insert") as HTMLButtonElement).disabled).toBe(true);
    type("URL", "/a b");
    expect(screen.getByText("This URL contains spaces - it may not work as a link.")).toBeTruthy();
    fireEvent.click(button("Insert"));
    expect(doc()).toBe("[/a b](/a b)");
  });

  it("link: Mod-k opens it, Cancel drops the tracked range and leaves the doc alone", async () => {
    const { doc, select, view } = mount("word", "raw");
    select(0, 4);
    fireEvent.keyDown(view.contentDOM, { key: "k", code: "KeyK", keyCode: 75, ctrlKey: true });
    await screen.findByRole("dialog", { name: "Create link" });
    expect(view.state.field(trackedRangesField)).toHaveLength(1);
    fireEvent.click(button("Cancel"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(view.state.field(trackedRangesField)).toEqual([]);
    expect(doc()).toBe("word");
  });

  it("image: always focuses the URL and keeps an empty alt", async () => {
    const { doc, sel } = mount("", "raw");
    fireEvent.click(button("Insert image"));
    await screen.findByRole("dialog", { name: "Insert image" });
    expect(screen.getByLabelText<HTMLInputElement>("Alt text").value).toBe("");
    expect(document.activeElement).toBe(screen.getByLabelText("URL"));
    type("URL", "/a b.png");
    expect(screen.getByText("This URL contains spaces - it may not work as an image source.")).toBeTruthy();
    fireEvent.click(button("Insert"));
    expect(doc()).toBe("![](/a b.png)");
    expect(sel().head).toBe(doc().length);
  });

  it("image: uses the selection as alt text", async () => {
    const { doc, select } = mount("a cat", "raw");
    select(2, 5);
    fireEvent.click(button("Insert image"));
    await screen.findByRole("dialog", { name: "Insert image" });
    type("URL", "/c.png");
    fireEvent.click(button("Insert"));
    expect(doc()).toBe("a ![cat](/c.png)");
  });

  it.each([
    ["mid-line", "text", 4, "text\n"],
    ["at a line start", "text\n", 5, "text\n"],
    ["in an empty document", "", 0, ""],
  ])("compare: puts the block on its own line %s", async (_, value, cursor, before) => {
    const { doc, select, sel, view } = mount(value, "raw");
    select(cursor);
    fireEvent.click(button("Insert image comparison"));
    await screen.findByRole("dialog", { name: "Insert image comparison" });
    type("before image URL", "/a.png");
    type("after image URL", "/b.png");
    type("before label", "Old");
    fireEvent.click(button("Vertical"));
    fireEvent.click(button("Slim grip bar"));
    fireEvent.click(button("Theme accent"));
    fireEvent.click(button("Insert"));
    expect(doc()).toBe(
      `${before}\`\`\`juxtapose\nbefore: /a.png "Old"\nafter: /b.png\norientation: vertical\nhandle: bar\naccent: theme\n\`\`\`\n`,
    );
    expect(sel().head).toBe(doc().length);
    expect(view.state.field(trackedRangesField)).toEqual([]);
  });
});

describe("reveal on press", () => {
  const FENCE = "intro\n\n```js\nlet a = 1;\n```\n\nend";
  const press = (el: Element, init: MouseEventInit = {}) => {
    const event = new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, ...init });
    act(() => { el.dispatchEvent(event); });
    return event;
  };

  it.each([
    ["code fence", FENCE, ".cm-codefence-widget-root"],
    ["horizontal rule", "intro\n\n---\n\nend", ".cm-wysiwyg-hr"],
    ["table", "intro\n\n| a |\n| - |\n| b |\n\nend", ".cm-table-widget-root"],
  ])("%s: a primary press puts the cursor in the block and shows its source", (_, value, selector) => {
    const { container, sel } = mount(value);
    const event = press(container.querySelector(selector)!);
    expect(sel().head).toBe(7);
    expect(event.defaultPrevented).toBe(true);
    expect(container.querySelector(selector)).toBeNull();
  });

  it.each([
    ["code fence", FENCE, ".cm-codefence-widget-root"],
    ["horizontal rule", "intro\n\n---\n\nend", ".cm-wysiwyg-hr"],
  ])("%s: ignores other buttons and reading mode", (_, value, selector) => {
    const editing = mount(value);
    expect(press(editing.container.querySelector(selector)!, { button: 2 }).defaultPrevented).toBe(false);
    expect(editing.sel().head).toBe(0);
    cleanup();
    const reading = mount(value, "reading");
    expect(press(reading.container.querySelector(selector)!).defaultPrevented).toBe(false);
    expect(reading.sel().head).toBe(0);
  });

  it("code fence: the copy button keeps its own press", () => {
    const { container, sel } = mount(FENCE);
    expect(press(container.querySelector("button[aria-label='Copy code']")!).defaultPrevented).toBe(false);
    expect(sel().head).toBe(0);
  });
});

it("reports the first edit at once, so the page can warn about unsaved text, and later ones in batches", () => {
  vi.useFakeTimers();
  try {
    const onChange = vi.fn();
    const { container } = render(<WysiwygEditor mode="editing" value="" onChange={onChange} />);
    const view = EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
    const type = (insert: string) => act(() => view.dispatch({ changes: { from: view.state.doc.length, insert } }));
    type("a");
    expect(onChange.mock.calls).toEqual([["a"]]);
    type("b");
    type("c");
    expect(onChange).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(500));
    expect(onChange.mock.calls).toEqual([["a"], ["abc"]]);
  } finally {
    vi.useRealTimers();
  }
});
