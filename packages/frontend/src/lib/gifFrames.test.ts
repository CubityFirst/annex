// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { composeGifFrames, parseGifAnimation } from "./gifFrames";
import { FakeCanvasContext, FakeImageData, buildGif, type GifFrameSpec } from "@/test/gif";

// Palette used by buildGif: 0 = red, 1 = green, 2 = blue, 3 = white.
const NAMES: Record<string, string> = { "255,0,0,255": "R", "0,255,0,255": "G", "0,0,255,255": "B", "255,255,255,255": "W" };

/** Every composited frame of a one-row GIF as letters, "." for transparent. */
function play(width: number, frames: GifFrameSpec[], file = buildGif(width, 1, frames)) {
  const out: { row: string; delayMs: number }[] = [];
  for (const { canvas, delayMs } of composeGifFrames(parseGifAnimation(file))) {
    const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
    let row = "";
    for (let i = 0; i < data.length; i += 4) row += NAMES[data.slice(i, i + 4).join(",")] ?? ".";
    out.push({ row, delayMs });
  }
  return out;
}
const rows = (width: number, frames: GifFrameSpec[]) => play(width, frames).map(f => f.row);

const originalGetContext = HTMLCanvasElement.prototype.getContext;
beforeAll(() => {
  const contexts = new WeakMap<HTMLCanvasElement, FakeCanvasContext>();
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    if (!contexts.has(this)) contexts.set(this, new FakeCanvasContext(this));
    return contexts.get(this);
  } as unknown as typeof originalGetContext;
  vi.stubGlobal("ImageData", FakeImageData);
});
afterAll(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext;
  vi.unstubAllGlobals();
});

describe("composeGifFrames", () => {
  it("draws partial frames over what is already there, leaving transparent pixels alone", () => {
    expect(rows(4, [
      { x: 0, w: 4, h: 1, px: [0, 0, 0, 0] },
      { x: 1, w: 2, h: 1, px: [1, 3], transparent: 3 },
    ])).toEqual(["RRRR", "RGRR"]);
  });

  it("clears only the previous frame's rectangle for disposal 2", () => {
    expect(rows(4, [
      { x: 0, w: 4, h: 1, px: [0, 0, 0, 0] },
      { x: 1, w: 2, h: 1, px: [1, 1], disposal: 2 },
      { x: 3, w: 1, h: 1, px: [2] },
    ])).toEqual(["RRRR", "RGGR", "R..B"]);
  });

  it("restores what was there before the previous frame for disposal 3", () => {
    expect(rows(4, [
      { x: 0, w: 4, h: 1, px: [0, 0, 0, 0] },
      { x: 1, w: 2, h: 1, px: [1, 1], disposal: 3 },
      { x: 0, w: 1, h: 1, px: [2], disposal: 3 },
      { x: 3, w: 1, h: 1, px: [3] },
    ])).toEqual(["RRRR", "RGGR", "BRRR", "RRRW"]);
  });

  it("keeps each frame's delay and treats 0 as 100 ms", () => {
    const px = [0];
    expect(play(1, [0, 2, 50].map(delay => ({ x: 0, w: 1, h: 1, px, delay }))).map(f => f.delayMs)).toEqual([100, 20, 500]);
  });

  it("plays more than 255 frames", () => {
    const frames = Array.from({ length: 300 }, (_, i) => ({ x: 0, w: 1, h: 1, px: [i % 3] }));
    const out = rows(1, frames);
    expect(out).toHaveLength(300);
    expect(out.slice(-3)).toEqual(["R", "G", "B"]);
  });

  it("decodes a frame only when it is asked for", () => {
    const file = buildGif(1, 1, [{ x: 0, w: 1, h: 1, px: [0] }, { x: 0, w: 0, h: 0, px: [] }]);
    const animation = parseGifAnimation(file);
    expect(animation.frameCount).toBe(2);
    const frames = composeGifFrames(animation);
    expect(frames.next().done).toBe(false);
    // The second frame is broken: it fails here, not when the file is opened.
    expect(() => frames.next()).toThrow();
  });
});
