// Test helpers for animated GIFs: a tiny encoder, and just enough of a 2D
// canvas for lib/gifFrames.ts to run in jsdom, which has no canvas.

export interface GifFrameSpec {
  x: number;
  w: number;
  h: number;
  /** Palette indexes 0-3: red, green, blue, white. */
  px: number[];
  delay?: number;
  disposal?: number;
  transparent?: number;
}

const u16 = (v: number) => [v & 0xFF, v >> 8];

export function buildGif(width: number, height: number, frames: GifFrameSpec[]): ArrayBuffer {
  const bytes = [
    ...[..."GIF89a"].map(c => c.charCodeAt(0)), ...u16(width), ...u16(height), 0x81, 0, 0,
    255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255,
  ];
  for (const f of frames) {
    bytes.push(0x21, 0xF9, 4, ((f.disposal ?? 0) << 2) | (f.transparent === undefined ? 0 : 1), ...u16(f.delay ?? 10), f.transparent ?? 0, 0);
    bytes.push(0x2C, ...u16(f.x), 0, 0, ...u16(f.w), ...u16(f.h), 0, 2);
    // Uncompressed LZW: a clear code before every pixel keeps codes 3 bits wide.
    const codes = [...f.px.flatMap(p => [4, p]), 5];
    const bits = codes.map(c => [c & 1, (c >> 1) & 1, c >> 2]).flat();
    const data: number[] = [];
    for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((s, b, n) => s | (b << n), 0));
    bytes.push(data.length, ...data, 0);
  }
  bytes.push(0x3B);
  return new Uint8Array(bytes).buffer;
}

export class FakeImageData {
  constructor(public data: Uint8ClampedArray, public width: number, public height: number) {
    if (width < 1 || height < 1) throw new Error("IndexSizeError");
  }
}

export class FakeCanvasContext {
  private px = new Uint8ClampedArray(0);
  constructor(private canvas: HTMLCanvasElement) {}

  // A real canvas is wiped when it is resized.
  pixels() {
    const size = this.canvas.width * this.canvas.height * 4;
    if (this.px.length !== size) this.px = new Uint8ClampedArray(size);
    return this.px;
  }

  private each(x: number, y: number, w: number, h: number, fn: (at: number, from: number) => void) {
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) fn(((y + r) * this.canvas.width + x + c) * 4, (r * w + c) * 4);
  }

  clearRect(x: number, y: number, w: number, h: number) {
    const px = this.pixels();
    this.each(x, y, w, h, at => px.fill(0, at, at + 4));
  }

  getImageData(x: number, y: number, w: number, h: number) {
    const px = this.pixels();
    const data = new Uint8ClampedArray(w * h * 4);
    this.each(x, y, w, h, (at, from) => data.set(px.subarray(at, at + 4), from));
    return new FakeImageData(data, w, h);
  }

  putImageData(image: FakeImageData, x: number, y: number) {
    const px = this.pixels();
    this.each(x, y, image.width, image.height, (at, from) => px.set(image.data.subarray(from, from + 4), at));
  }

  drawImage(source: HTMLCanvasElement, x: number, y: number) {
    const px = this.pixels();
    const from = (source.getContext("2d") as unknown as FakeCanvasContext).pixels();
    this.each(x, y, source.width, source.height, (at, f) => { if (from[f + 3]) px.set(from.subarray(f, f + 4), at); });
  }

  setTransform() {}
  fillRect() {}
  save() {}
  restore() {}
  translate() {}
  scale() {}
  rotate() {}
}
