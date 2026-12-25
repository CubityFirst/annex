import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/components/AuthenticatedImage", () => ({
  AuthenticatedImage: ({ alt, style }: { alt: string; style?: React.CSSProperties }) => <img alt={alt} style={style} />,
}));
vi.mock("@/components/wysiwyg/context/RendererContext", () => ({ useRendererCtx: () => ({}) }));

import { JuxtaposeCompare } from "./JuxtaposeCompare";

// jsdom has no PointerEvent, so give pointer events a class that carries clientX.
window.PointerEvent ??= MouseEvent as typeof PointerEvent;

type Props = React.ComponentProps<typeof JuxtaposeCompare>;

function renderSlider(props: Partial<Props> = {}) {
  render(
    <JuxtaposeCompare before="/a.png" after="/b.png" orientation="horizontal" startAt={50} handle="arrows" interactive {...props} />,
  );
  return screen.getByRole("slider", { name: "Comparison slider" });
}
const value = (slider: HTMLElement) => Number(slider.getAttribute("aria-valuenow"));

describe("JuxtaposeCompare", () => {
  it.each([
    ["horizontal", "ArrowLeft", "ArrowRight"],
    ["vertical", "ArrowUp", "ArrowDown"],
  ] as const)("moves a %s divider with the keyboard and stops at the ends", (orientation, back, forward) => {
    const slider = renderSlider({ orientation });
    expect(slider).toHaveAttribute("aria-orientation", orientation);
    fireEvent.keyDown(slider, { key: forward });
    expect(value(slider)).toBe(52);
    fireEvent.keyDown(slider, { key: back, shiftKey: true });
    expect(value(slider)).toBe(42);
    fireEvent.keyDown(slider, { key: "End" });
    expect(value(slider)).toBe(100);
    fireEvent.keyDown(slider, { key: forward });
    expect(value(slider)).toBe(100);
    fireEvent.keyDown(slider, { key: "Home" });
    expect(value(slider)).toBe(0);
    // fireEvent returns false when the default action was prevented.
    expect(fireEvent.keyDown(slider, { key: back })).toBe(false);
    expect(value(slider)).toBe(0);
    expect(fireEvent.keyDown(slider, { key: "Tab" })).toBe(true);
  });

  it("follows the pointer only while it is pressed", () => {
    const slider = renderSlider();
    const box = slider.parentElement!;
    box.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect;
    fireEvent.pointerMove(box, { clientX: 20 });
    expect(value(slider)).toBe(50);
    fireEvent.pointerDown(box, { clientX: 50 });
    expect(value(slider)).toBe(25);
    expect(slider.style.transition).toContain("left");
    fireEvent.pointerMove(box, { clientX: 500 });
    expect(value(slider)).toBe(100);
    expect(slider.style.transition).toBe("");
    fireEvent.pointerUp(box);
    fireEvent.pointerMove(box, { clientX: 20 });
    expect(value(slider)).toBe(100);
  });

  it.each([
    ["arrows", "horizontal", { left: "30%", top: "50%" }, "h-7 w-7"],
    ["arrows", "vertical", { left: "50%", top: "30%" }, "h-7 w-7"],
    ["bar", "horizontal", { left: "30%", top: "50%" }, "h-7 w-1.5"],
    ["bar", "vertical", { left: "50%", top: "30%" }, "h-1.5 w-7"],
  ] as const)("draws the %s handle on a %s divider", (handle, orientation, position, size) => {
    const slider = renderSlider({ handle, orientation, startAt: 30, accent: "#000" });
    const { left, top, background, pointerEvents } = slider.style;
    expect({ left, top }).toEqual(position);
    expect(slider).toHaveClass(...size.split(" "));
    expect(background).toBe("rgb(0, 0, 0)");
    expect(pointerEvents).toBe("auto");
    expect(slider.querySelectorAll("svg")).toHaveLength(handle === "bar" ? 0 : 1);
    if (handle === "arrows") expect(slider.style.color).toBe("rgb(255, 255, 255)");
  });

  it("is a static preview when it isn't interactive", () => {
    const slider = renderSlider({ interactive: false });
    expect(slider).toHaveAttribute("tabindex", "-1");
    fireEvent.keyDown(slider, { key: "End" });
    fireEvent.pointerDown(slider.parentElement!, { clientX: 10 });
    expect(value(slider)).toBe(50);
  });
});
