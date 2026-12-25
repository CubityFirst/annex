import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/components/AudioVisualizer", () => ({ AudioVisualizer: () => null }));

import { AudioEmbed } from "./AudioEmbed";

// jsdom has no PointerEvent, so give pointer events a class that carries clientX.
window.PointerEvent ??= MouseEvent as typeof PointerEvent;

beforeEach(() => { vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); });

function renderSmall() {
  const outside = vi.fn();
  const { container } = render(<AudioEmbed src="https://example.com/a.mp3" alt="Song" size="small" />);
  for (const type of ["pointerdown", "mousedown", "click", "pointerup"]) container.addEventListener(type, e => outside(e.type));
  const audio = container.querySelector("audio")!;
  Object.defineProperty(audio, "duration", { value: 200 });
  const track = screen.getByRole("slider", { name: "Seek" });
  track.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect;
  return { audio, track, outside };
}

describe("AudioEmbed (small)", () => {
  it("scrubs with click and drag without the events reaching the editor", () => {
    const { audio, track, outside } = renderSmall();
    fireEvent.pointerMove(track, { clientX: 90 });
    expect(audio.currentTime).toBe(0);

    fireEvent.pointerDown(track, { clientX: 25 });
    fireEvent.mouseDown(track);
    expect(audio.currentTime).toBe(50);
    expect(track).toHaveAttribute("aria-valuenow", "25");
    fireEvent.pointerMove(track, { clientX: 500 });
    expect(audio.currentTime).toBe(200);
    fireEvent.pointerUp(track);
    fireEvent.click(track);
    expect(outside).not.toHaveBeenCalled();

    fireEvent.pointerMove(track, { clientX: 10 });
    expect(audio.currentTime).toBe(200);
    // Not a drag of ours, so it carries on up.
    fireEvent.pointerUp(track);
    expect(outside).toHaveBeenCalledExactlyOnceWith("pointerup");
  });

  it("shows whether the track is playing", () => {
    const { audio } = renderSmall();
    fireEvent.play(audio);
    expect(screen.getByRole("button", { name: "Pause" })).toBeInTheDocument();
    fireEvent.pause(audio);
    expect(screen.getByRole("button", { name: "Play" })).toBeInTheDocument();
  });

  it("keeps the volume slider open for a moment after the pointer leaves", () => {
    vi.useFakeTimers();
    renderSmall();
    const button = screen.getByRole("button", { name: /^Volume/ });
    fireEvent.mouseEnter(button);
    fireEvent.mouseLeave(button);
    act(() => { vi.advanceTimersByTime(2900); });
    expect(button).toHaveAttribute("aria-expanded", "true");
    act(() => { vi.advanceTimersByTime(200); });
    expect(button).toHaveAttribute("aria-expanded", "false");
  });
});
