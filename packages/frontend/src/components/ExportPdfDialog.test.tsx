import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ExportPdfDialog } from "./ExportPdfDialog";

let print: ReturnType<typeof vi.fn>;
let printed: string[];

// Stands in for DocPage's article with its print copy.
function setCopy(html: string | null) {
  document.querySelector("[data-pdf-print-target]")!.innerHTML =
    html === null ? "" : `<div class="pdf-print-mirror">${html}</div>`;
}

const PENDING = `<p>Text</p><span data-print-state="pending">Rendering diagram…</span>`;
const FAILED = `<p>Text</p><a data-print-state="failed">Image unavailable</a>`;

const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const exportButton = () => screen.getByRole("button", { name: /Export|Preparing/ });

describe("ExportPdfDialog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = `<div id="app"><article data-pdf-print-target></article></div>`;
    printed = [];
    print = vi.fn(() => { printed.push(document.getElementById("pdf-print-root")!.innerHTML); });
    window.print = print as unknown as typeof window.print;
  });
  afterEach(() => {
    window.dispatchEvent(new Event("afterprint"));
    vi.useRealTimers();
  });

  function open() {
    const onExport = vi.fn();
    const onOpenChange = vi.fn();
    const view = render(<ExportPdfDialog open onOpenChange={onOpenChange} onExport={onExport} documentName="Doc" />);
    return { ...view, onExport, onOpenChange };
  }

  it("prints a finished copy without its loading markers", async () => {
    setCopy(`<p>Text</p><a data-print-state="failed">Image unavailable</a>`);
    const { onExport, onOpenChange } = open();
    fireEvent.click(exportButton());
    expect(onExport).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    await tick(100);
    expect(print).toHaveBeenCalledTimes(1);
    expect(printed[0]).toContain(`<div class="pdf-print-mirror" style="display: block;"><p>Text</p><a>Image unavailable</a></div>`);
  });

  it("waits for images and diagrams, and says so", async () => {
    setCopy(PENDING);
    open();
    expect(exportButton()).toBeDisabled();
    expect(exportButton()).toHaveTextContent("Preparing…");
    await tick(3000);
    expect(exportButton()).toBeDisabled();
    setCopy("<p>Text</p><svg></svg>");
    await tick(100);
    expect(exportButton()).toBeEnabled();
    expect(exportButton()).toHaveTextContent("Export");
    fireEvent.click(exportButton());
    await tick(100);
    expect(print).toHaveBeenCalledTimes(1);
  });

  it("waits for an image the browser is still downloading", async () => {
    setCopy(`<img src="https://example.com/a.png">`);
    const img = document.querySelector<HTMLImageElement>(".pdf-print-mirror img")!;
    let complete = false;
    Object.defineProperty(img, "complete", { get: () => complete });
    open();
    expect(exportButton()).toBeDisabled();
    complete = true;
    await tick(100);
    expect(exportButton()).toBeEnabled();
  });

  it("says when something couldn't be loaded", async () => {
    setCopy(FAILED);
    open();
    expect(screen.getByText(/couldn't be loaded/)).toBeInTheDocument();
    expect(exportButton()).toBeEnabled();
  });

  it("stops waiting after ten seconds", async () => {
    setCopy(PENDING);
    open();
    await tick(9500);
    expect(exportButton()).toBeDisabled();
    await tick(600);
    expect(exportButton()).toBeEnabled();
    expect(screen.getByText(/still loading/)).toBeInTheDocument();
    fireEvent.click(exportButton());
    await tick(100);
    expect(print).toHaveBeenCalledTimes(1);
  });

  it("never offers a copy whose text isn't in yet, however long that takes", async () => {
    setCopy("");
    document.querySelector(".pdf-print-mirror")!.setAttribute("data-print-state", "building");
    open();
    await tick(30_000);
    expect(exportButton()).toBeDisabled();
    setCopy(PENDING);
    await tick(9500);
    expect(exportButton()).toBeDisabled();
    await tick(600);
    expect(exportButton()).toBeEnabled();
  });

  it("can export a page that has no print copy", () => {
    setCopy(null);
    open();
    expect(exportButton()).toBeEnabled();
  });

  it("prints once when Export is clicked again while the dialog closes", async () => {
    // Browsers keep the dialog up for its closing animation; jsdom has none.
    const real = window.getComputedStyle.bind(window);
    const styles = vi.spyOn(window, "getComputedStyle").mockImplementation(el =>
      new Proxy(real(el), {
        get: (style, key) => key === "animationName"
          ? (el as HTMLElement).dataset?.state ?? "none"
          : Reflect.get(style, key, style),
      }));
    setCopy("<p>Text</p>");
    render(<ExportPdfDialog trigger={<button>Open</button>} />);
    fireEvent.click(screen.getByText("Open"));
    const button = exportButton();
    fireEvent.click(button);
    expect(button).toBeInTheDocument();
    fireEvent.click(button);
    await tick(100);
    expect(print).toHaveBeenCalledTimes(1);
    styles.mockRestore();
  });

  it("never prints after it was closed while preparing", async () => {
    setCopy(PENDING);
    const { rerender, unmount } = open();
    rerender(<ExportPdfDialog open={false} />);
    setCopy("<p>Text</p>");
    await tick(11_000);
    unmount();
    await tick(1000);
    expect(print).not.toHaveBeenCalled();
  });
});
