import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AvatarCropDialog } from "./AvatarCropDialog";
import { FakeCanvasContext, FakeImageData, buildGif, type GifFrameSpec } from "@/test/gif";

const GOOD: GifFrameSpec = { x: 0, w: 1, h: 1, px: [0] };
// Parses fine, but can't be drawn: only noticed when the frame is reached.
const BROKEN: GifFrameSpec = { x: 0, w: 0, h: 0, px: [] };
const frames = (n: number) => Array.from({ length: n }, () => GOOD);
const gifFile = (specs: GifFrameSpec[]) => new File([buildGif(1, 1, specs)], "a.gif", { type: "image/gif" });

// The smallest thing the muxer accepts as a still WebP.
const STILL = new Uint8Array([..."RIFF\x0e\0\0\0WEBPVP8 \x02\0\0\0ab"].map(c => c.charCodeAt(0)));

let pending: (() => void)[];
let holdEncodes: boolean;
let imageLoads: boolean;
const original = { getContext: HTMLCanvasElement.prototype.getContext, toBlob: HTMLCanvasElement.prototype.toBlob };

beforeEach(() => {
  pending = [];
  holdEncodes = false;
  imageLoads = true;
  const contexts = new WeakMap<HTMLCanvasElement, FakeCanvasContext>();
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    if (!contexts.has(this)) contexts.set(this, new FakeCanvasContext(this));
    return contexts.get(this);
  } as unknown as typeof original.getContext;
  // Only the output canvas is encoded, and its pixels aren't checked here.
  FakeCanvasContext.prototype.drawImage = vi.fn();
  HTMLCanvasElement.prototype.toBlob = function (cb: BlobCallback) {
    const finish = () => cb(new Blob([STILL], { type: "image/webp" }));
    if (holdEncodes) pending.push(finish);
    else setTimeout(finish, 0);
  };
  vi.stubGlobal("ImageData", FakeImageData);
  vi.stubGlobal("Image", class {
    onload?: () => void;
    onerror?: () => void;
    set src(_: string) { setTimeout(() => (imageLoads ? this.onload : this.onerror)?.(), 0); }
  });
  // jsdom has no Blob.arrayBuffer.
  Blob.prototype.arrayBuffer = function () {
    return new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(this);
    });
  };
  URL.createObjectURL = () => "blob:test";
  URL.revokeObjectURL = () => {};
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const originalDraw = FakeCanvasContext.prototype.drawImage;
afterEach(() => {
  HTMLCanvasElement.prototype.getContext = original.getContext;
  HTMLCanvasElement.prototype.toBlob = original.toBlob;
  FakeCanvasContext.prototype.drawImage = originalDraw;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(file: File) {
  const onApply = vi.fn<(blob: Blob) => Promise<void>>().mockResolvedValue();
  const onClose = vi.fn();
  const view = render(<AvatarCropDialog file={file} onApply={onApply} onClose={onClose} />);
  const apply = async () => {
    await waitFor(() => expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "Apply" }));
  };
  return { ...view, onApply, onClose, apply };
}

async function frameCount(blob: Blob) {
  return new TextDecoder("latin1").decode(await blob.arrayBuffer()).split("ANMF").length - 1;
}
const settle = () => act(() => new Promise<void>(r => setTimeout(r, 50)));

describe("AvatarCropDialog with a GIF", () => {
  it("uploads every frame once", async () => {
    const { onApply, apply } = await open(gifFile(frames(12)));
    await apply();
    await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
    expect(onApply.mock.calls[0][0].type).toBe("image/webp");
    expect(await frameCount(onApply.mock.calls[0][0])).toBe(12);
  });

  it("uploads once when Apply is pressed twice at once", async () => {
    const { onApply } = await open(gifFile(frames(3)));
    await waitFor(() => expect(screen.getByRole("button", { name: "Apply" })).toBeEnabled());
    const button = screen.getByRole("button", { name: "Apply" });
    act(() => { button.click(); button.click(); });
    await waitFor(() => expect(onApply).toHaveBeenCalled());
    await settle();
    expect(onApply).toHaveBeenCalledTimes(1);
  });

  it("shows progress, limits how many frames wait to be encoded, and can be cancelled", async () => {
    holdEncodes = true;
    const { onApply, onClose, apply, unmount } = await open(gifFile(frames(12)));
    await apply();
    await waitFor(() => expect(pending).toHaveLength(4));
    await settle();
    expect(pending).toHaveLength(4);
    act(() => pending[0]());
    expect(await screen.findByRole("button", { name: "Encoding 1/12…" })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();
    holdEncodes = false;
    pending.forEach(finish => finish());
    await settle();
    expect(onApply).not.toHaveBeenCalled();
  });

  it("can't be closed while the result is uploading", async () => {
    const { onApply, onClose, apply } = await open(gifFile(frames(2)));
    onApply.mockReturnValue(new Promise(() => {}));
    await apply();
    expect(await screen.findByRole("button", { name: "Applying…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("uploads nothing from a GIF that breaks halfway, says so, then offers a still image", async () => {
    const { onApply, apply } = await open(gifFile([...frames(6), BROKEN]));
    await apply();
    expect(await screen.findByRole("alert")).toHaveTextContent(/animation couldn’t be read/);
    expect(onApply).not.toHaveBeenCalled();
    await apply();
    await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
    expect(await frameCount(onApply.mock.calls[0][0])).toBe(0);
  });

  it("drops the old file's frames when another file is chosen", async () => {
    holdEncodes = true;
    const { onApply, onClose, apply, rerender } = await open(gifFile(frames(12)));
    await apply();
    await waitFor(() => expect(pending).toHaveLength(4));
    rerender(<AvatarCropDialog file={gifFile(frames(3))} onApply={onApply} onClose={onClose} />);
    holdEncodes = false;
    act(() => pending.forEach(finish => finish()));
    await settle();
    expect(onApply).not.toHaveBeenCalled();
    await apply();
    await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
    expect(await frameCount(onApply.mock.calls[0][0])).toBe(3);
  });

  it("says when the file isn't an image at all", async () => {
    imageLoads = false;
    const { onApply, apply } = await open(new File(["not a gif"], "a.gif", { type: "image/gif" }));
    await apply();
    expect(await screen.findByRole("alert")).toHaveTextContent(/image couldn’t be read/);
    expect(onApply).not.toHaveBeenCalled();
  });
});
