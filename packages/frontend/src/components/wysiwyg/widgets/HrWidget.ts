import { WidgetType, type EditorView } from "@codemirror/view";
import { revealOnPointerDown } from "./ReactWidget";

export class HrWidget extends WidgetType {
  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = "cm-wysiwyg-hr";
    const hr = document.createElement("hr");
    wrap.appendChild(hr);
    revealOnPointerDown(wrap, view);
    return wrap;
  }

  eq(other: WidgetType): boolean {
    return other instanceof HrWidget;
  }

  // 0.75em top+bottom padding (16px base) + the 1px rule.
  get estimatedHeight(): number {
    return 25;
  }

  ignoreEvent(event: Event): boolean {
    if (event.type === "mousedown" || event.type === "click") return false;
    return true;
  }
}
