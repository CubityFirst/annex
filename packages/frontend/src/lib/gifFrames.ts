import { decompressFrame, parseGIF, type ParsedGif } from "gifuct-js";

export interface GifAnimation {
  gif: ParsedGif;
  frameCount: number;
}

type ImageFrame = Parameters<typeof decompressFrame>[0];

function imageFrames(gif: ParsedGif): ImageFrame[] {
  return gif.frames.filter((f): f is ImageFrame => "image" in f && !!f.image);
}

// Reads the GIF's structure only; the pixels stay compressed until
// composeGifFrames reaches them. Throws if the file is too damaged to parse.
export function parseGifAnimation(buf: ArrayBuffer): GifAnimation {
  const gif = parseGIF(buf);
  return { gif, frameCount: imageFrames(gif).length };
}

// Yields each animation frame fully composited (resolved against the GIF's
// disposal semantics) at the GIF's logical screen size. Only one frame is
// decoded at a time, so memory doesn't grow with the frame count. The same
// canvas is yielded every time: draw it before asking for the next frame.
// Throws when it reaches a frame that can't be decoded.
export function* composeGifFrames({ gif }: GifAnimation): Generator<{ canvas: HTMLCanvasElement; delayMs: number }> {
  const { width, height } = gif.lsd;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const patchCanvas = document.createElement("canvas");
  const patchCtx = patchCanvas.getContext("2d")!;

  let prevDisposal = 0;
  let prevDims: { top: number; left: number; width: number; height: number } | null = null;
  let savedState: ImageData | null = null;

  for (const raw of imageFrames(gif)) {
    const frame = decompressFrame(raw, gif.gct, true);
    // Apply previous frame's disposal before drawing this one.
    // Type 2 = clear the prior frame's rectangle; type 3 = restore
    // the canvas to whatever it looked like before the prior frame.
    // 0/1 = leave alone (the common case).
    if (prevDisposal === 2 && prevDims) {
      ctx.clearRect(prevDims.left, prevDims.top, prevDims.width, prevDims.height);
    } else if (prevDisposal === 3 && savedState) {
      ctx.putImageData(savedState, 0, 0);
    }
    savedState = frame.disposalType === 3 ? ctx.getImageData(0, 0, width, height) : null;

    // Composite the frame patch via a temp canvas so alpha=0 pixels
    // don't overwrite the cumulative state (putImageData ignores
    // existing pixels - drawImage respects them).
    patchCanvas.width = frame.dims.width;
    patchCanvas.height = frame.dims.height;
    patchCtx.putImageData(new ImageData(new Uint8ClampedArray(frame.patch), frame.dims.width, frame.dims.height), 0, 0);
    ctx.drawImage(patchCanvas, frame.dims.left, frame.dims.top);

    prevDims = frame.dims;
    prevDisposal = frame.disposalType ?? 0;
    yield { canvas, delayMs: frame.delay > 0 ? frame.delay : 100 };
  }
}
