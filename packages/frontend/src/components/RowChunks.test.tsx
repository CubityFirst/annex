// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { RowChunks } from "./RowChunks";

let observers: { el: Element; notify: (near: boolean) => void }[];

beforeEach(() => {
  observers = [];
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private readonly cb: (entries: { isIntersecting: boolean }[]) => void) {}
    observe(el: Element) { observers.push({ el, notify: near => this.cb([{ isIntersecting: near }]) }); }
    disconnect() {}
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const list = (n: number, mark = "") => (
  <RowChunks items={Array.from({ length: n }, (_, i) => `row ${i}${mark}`)} rowHeight={40}>
    {(item, i) => <p key={i} data-index={i}>{item}</p>}
  </RowChunks>
);
const texts = () => screen.getAllByText(/^row /).map(el => el.textContent);

describe("RowChunks", () => {
  it("adds nothing around a short list", () => {
    const { container } = render(list(100));
    expect(container.children).toHaveLength(100);
    expect(observers).toHaveLength(0);
  });

  it("ends up with every row of a long list, in order and with the right index", async () => {
    render(list(260));
    await vi.waitFor(() => expect(texts()).toHaveLength(260));
    expect(texts()).toEqual(Array.from({ length: 260 }, (_, i) => `row ${i}`));
    expect(screen.getByText("row 259").dataset.index).toBe("259");
  });

  it("updates rows both near the screen and away from it, without replacing them", async () => {
    const { rerender } = render(list(260));
    await vi.waitFor(() => expect(texts()).toHaveLength(260));
    act(() => { observers[0].notify(false); observers[4].notify(true); });
    const [away, near] = [screen.getByText("row 3"), screen.getByText("row 110")];
    rerender(list(260, "!"));
    await vi.waitFor(() => expect(texts().every(t => t!.endsWith("!"))).toBe(true));
    expect(away.textContent).toBe("row 3!");
    expect(near.textContent).toBe("row 110!");
    expect(away.isConnected && near.isConnected).toBe(true);
  });

  it("follows a list that gets shorter", async () => {
    const { rerender } = render(list(260));
    await vi.waitFor(() => expect(texts()).toHaveLength(260));
    rerender(list(130));
    await vi.waitFor(() => expect(texts()).toHaveLength(130));
  });
});
