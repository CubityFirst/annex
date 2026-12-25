import { useState, useEffect, useRef } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { ImageIcon, RotateCw } from "lucide-react";
import type { GifAnimation } from "@/lib/gifFrames";

const CONTAINER_W = 320;
const CONTAINER_H = 260;
const CIRCLE_R = 116;
const OUTPUT_SIZE = 512;

// How many frames may be encoding in the background at once while the next
// ones are decoded. Each holds one OUTPUT_SIZE snapshot, so keep it small.
const MAX_ENCODING = 4;

const GIF_DAMAGED = "This GIF’s animation couldn’t be read, so the file may be damaged. Apply will use a still image, or you can cancel and choose another file.";
const IMAGE_UNREADABLE = "This image couldn’t be read. Cancel and choose another file.";

function clampOffset(ox: number, oy: number, scale: number, natW: number, natH: number, rotation: number) {
  const swapped = rotation === 90 || rotation === 270;
  const effW = (swapped ? natH : natW) * scale;
  const effH = (swapped ? natW : natH) * scale;
  const maxX = Math.max(0, effW / 2 - CIRCLE_R);
  const maxY = Math.max(0, effH / 2 - CIRCLE_R);
  return {
    x: Math.min(maxX, Math.max(-maxX, ox)),
    y: Math.min(maxY, Math.max(-maxY, oy)),
  };
}

// Zoom around an arbitrary screen point (mx, my) relative to container centre.
// Keeps the image pixel under that point fixed as scale changes.
function zoomAround(mx: number, my: number, oldScale: number, newScale: number, oldOffset: { x: number; y: number }) {
  const ratio = newScale / oldScale;
  return {
    x: mx * (1 - ratio) + oldOffset.x * ratio,
    y: my * (1 - ratio) + oldOffset.y * ratio,
  };
}

interface AvatarCropDialogProps {
  file: File;
  onApply: (blob: Blob) => Promise<void>;
  onClose: () => void;
  /** Visual shape of the crop overlay. The output is always a square 512×512
   * blob - `shape` only changes the mask cutout + border the user sees while
   * cropping. Default "circle" for user avatars; pass "square" for project
   * icons where the rendered image is shown un-clipped. */
  shape?: "circle" | "square";
}

export function AvatarCropDialog({ file, onApply, onClose, shape = "circle" }: AvatarCropDialogProps) {
  const [imageSrc, setImageSrc] = useState("");
  const [naturalSize, setNaturalSize] = useState({ w: 1, h: 1 });
  const [minScale, setMinScale] = useState(1);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [rotation, setRotation] = useState(0);
  const [applying, setApplying] = useState(false);
  // Set for animated GIFs only. Holds the compressed frames; Apply decodes
  // them one at a time.
  const [gif, setGif] = useState<GifAnimation | null>(null);
  const [gifDecoding, setGifDecoding] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [encodeProgress, setEncodeProgress] = useState<{ done: number; total: number } | null>(null);

  // Present only while frames are being encoded, which is when Apply can
  // still be cancelled. Cleared before the result is handed to onApply.
  const encodingRef = useRef<AbortController | null>(null);
  // Blocks a second Apply that arrives before the button re-renders disabled.
  const applyingRef = useRef(false);

  const containerRef = useRef<HTMLDivElement>(null);
  // Map of active pointer ids → their current client positions
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  // State captured at the moment a drag or pinch gesture begins
  const dragRef = useRef<{ startX: number; startY: number; startOX: number; startOY: number } | null>(null);
  const pinchRef = useRef<{
    startDist: number;
    startScale: number;
    startOffset: { x: number; y: number };
    startMid: { x: number; y: number };
  } | null>(null);

  useEffect(() => {
    const url = URL.createObjectURL(file);
    setImageSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // Read an animated GIF's structure so the Apply step can re-encode every
  // frame through the user's crop transform. Single-frame GIFs fall back
  // to the static path (no animation to preserve).
  useEffect(() => {
    const isGif = file.type === "image/gif";
    setGif(null);
    setProblem(null);
    setGifDecoding(isGif);
    if (!isGif) return;
    let cancelled = false;
    (async () => {
      try {
        const [{ parseGifAnimation }, buf] = await Promise.all([
          import("@/lib/gifFrames"),
          file.arrayBuffer(),
        ]);
        if (cancelled) return;
        const parsed = parseGifAnimation(buf);
        if (parsed.frameCount > 1) setGif(parsed);
      } catch (err) {
        if (cancelled) return;
        console.error("GIF decode failed; falling back to static crop", err);
        setProblem(GIF_DAMAGED);
      } finally {
        if (!cancelled) setGifDecoding(false);
      }
    })();
    return () => { cancelled = true; };
  }, [file]);

  // Stop encoding when the file is replaced or the dialog unmounts.
  useEffect(() => {
    return () => encodingRef.current?.abort();
  }, [file]);

  function handleImageLoad(e: React.SyntheticEvent<HTMLImageElement>) {
    const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
    setNaturalSize({ w, h });
    const ms = Math.max((CIRCLE_R * 2) / w, (CIRCLE_R * 2) / h);
    setMinScale(ms);
    setScale(ms);
    setOffset({ x: 0, y: 0 });
    setRotation(0);
  }

  function beginPinch(pts: { x: number; y: number }[]) {
    const [a, b] = pts;
    pinchRef.current = {
      startDist: Math.hypot(b.x - a.x, b.y - a.y),
      startScale: scale,
      startOffset: { x: offset.x, y: offset.y },
      startMid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    };
    dragRef.current = null;
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    const pts = [...pointersRef.current.values()];
    if (pts.length >= 2) {
      beginPinch(pts);
    } else {
      dragRef.current = { startX: e.clientX, startY: e.clientY, startOX: offset.x, startOY: offset.y };
      pinchRef.current = null;
    }
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...pointersRef.current.values()];

    if (pts.length >= 2 && pinchRef.current) {
      const { startDist, startScale, startOffset, startMid } = pinchRef.current;
      const [a, b] = pts;
      const newDist = Math.hypot(b.x - a.x, b.y - a.y);
      const newMid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };

      const newScale = Math.min(minScale * 4, Math.max(minScale, startScale * (newDist / startDist)));

      // Midpoint in container-relative coords (origin = container centre)
      const rect = containerRef.current!.getBoundingClientRect();
      const mx = startMid.x - rect.left - CONTAINER_W / 2;
      const my = startMid.y - rect.top - CONTAINER_H / 2;

      // Zoom around the initial pinch midpoint, then add any panning
      const zoomed = zoomAround(mx, my, startScale, newScale, startOffset);
      const panX = newMid.x - startMid.x;
      const panY = newMid.y - startMid.y;

      setScale(newScale);
      setOffset(clampOffset(zoomed.x + panX, zoomed.y + panY, newScale, naturalSize.w, naturalSize.h, rotation));
    } else if (pts.length === 1 && dragRef.current) {
      setOffset(clampOffset(
        dragRef.current.startOX + e.clientX - dragRef.current.startX,
        dragRef.current.startOY + e.clientY - dragRef.current.startY,
        scale, naturalSize.w, naturalSize.h, rotation,
      ));
    }
  }

  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    pointersRef.current.delete(e.pointerId);
    pinchRef.current = null;

    const remaining = [...pointersRef.current.entries()];
    if (remaining.length === 1) {
      const [, pt] = remaining[0];
      dragRef.current = { startX: pt.x, startY: pt.y, startOX: offset.x, startOY: offset.y };
    } else {
      dragRef.current = null;
    }
  }

  // Slider zooms around the circle centre (mx = my = 0)
  function handleSliderChange(pct: number) {
    const newScale = minScale + pct * (minScale * 3);
    const newOffset = zoomAround(0, 0, scale, newScale, offset);
    setScale(newScale);
    setOffset(clampOffset(newOffset.x, newOffset.y, newScale, naturalSize.w, naturalSize.h, rotation));
  }

  function handleRotate() {
    const newRotation = (rotation + 90) % 360;
    setRotation(newRotation);
    setOffset(prev => clampOffset(prev.x, prev.y, scale, naturalSize.w, naturalSize.h, newRotation));
  }

  function handleReset() {
    setScale(minScale);
    setOffset({ x: 0, y: 0 });
    setRotation(0);
  }

  // Keyboard-operable pan so the image can be repositioned without a
  // pointer. Arrow keys nudge the image in the pressed direction (Shift =
  // larger step); offsets are clamped the same way as a drag.
  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const step = e.shiftKey ? 20 : 5;
    let dx = 0;
    let dy = 0;
    switch (e.key) {
      case "ArrowLeft": dx = -step; break;
      case "ArrowRight": dx = step; break;
      case "ArrowUp": dy = -step; break;
      case "ArrowDown": dy = step; break;
      default: return;
    }
    e.preventDefault();
    setOffset(prev => clampOffset(prev.x + dx, prev.y + dy, scale, naturalSize.w, naturalSize.h, rotation));
  }

  // Reproduce the layout the user sees in the preview onto a 512×512
  // canvas: translate to centre → fit the circle to the output → apply
  // pan/rotate/zoom → draw the source image centred. Same transform is
  // used for static images and animated GIF frames so the framing matches
  // 1:1.
  function applyCropTransform(ctx: CanvasRenderingContext2D, srcW: number, srcH: number) {
    ctx.translate(OUTPUT_SIZE / 2, OUTPUT_SIZE / 2);
    ctx.scale(OUTPUT_SIZE / (CIRCLE_R * 2), OUTPUT_SIZE / (CIRCLE_R * 2));
    ctx.translate(offset.x, offset.y);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(scale, scale);
    ctx.translate(-srcW / 2, -srcH / 2);
  }

  async function encodeAnimatedWebP(animation: GifAnimation, signal: AbortSignal): Promise<Blob> {
    const total = animation.frameCount;
    let done = 0;
    setEncodeProgress({ done, total });
    const [{ composeGifFrames }, { muxAnimatedWebP }] = await Promise.all([
      import("@/lib/gifFrames"),
      import("@/lib/webpMux"),
    ]);
    const canvas = document.createElement("canvas");
    canvas.width = OUTPUT_SIZE;
    canvas.height = OUTPUT_SIZE;
    const ctx = canvas.getContext("2d")!;

    // toBlob snapshots the canvas when called, so the next frame can be
    // decoded and drawn while this one is still being encoded.
    async function encodeFrame(delayMs: number) {
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(b => (b ? resolve(b) : reject(new Error("WebP encode failed"))), "image/webp", 0.9),
      );
      const webp = new Uint8Array(await blob.arrayBuffer());
      done++;
      if (!signal.aborted) setEncodeProgress({ done, total });
      return { webp, delayMs };
    }

    const encoding: ReturnType<typeof encodeFrame>[] = [];
    for (const frame of composeGifFrames(animation)) {
      // Match the static path's implicit black background - the preview
      // shows the same and the avatar gets clipped to a circle anyway.
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = "black";
      ctx.fillRect(0, 0, OUTPUT_SIZE, OUTPUT_SIZE);
      ctx.save();
      applyCropTransform(ctx, frame.canvas.width, frame.canvas.height);
      ctx.drawImage(frame.canvas, 0, 0);
      ctx.restore();

      const job = encodeFrame(frame.delayMs);
      // A failure is reported where the job is awaited, which can be later
      // (or never, if we stop first).
      job.catch(() => {});
      encoding.push(job);
      await encoding[encoding.length - MAX_ENCODING];
      // Yield so the UI can repaint between frames - without it a
      // 100-frame avatar would freeze the dialog with no feedback.
      await new Promise<void>(r => setTimeout(r, 0));
      signal.throwIfAborted();
    }
    const encoded = await Promise.all(encoding);
    signal.throwIfAborted();
    const muxed = muxAnimatedWebP(encoded, OUTPUT_SIZE, OUTPUT_SIZE);
    // Copy into a fresh ArrayBuffer - TS's lib.dom narrows BlobPart to an
    // ArrayBuffer-backed view, not a generic ArrayBufferLike.
    const buf = new ArrayBuffer(muxed.byteLength);
    new Uint8Array(buf).set(muxed);
    return new Blob([buf], { type: "image/webp" });
  }

  async function handleApply() {
    if (!imageSrc || applyingRef.current) return;
    applyingRef.current = true;
    setApplying(true);
    try {
      if (gif) {
        const controller = new AbortController();
        encodingRef.current = controller;
        let blob: Blob;
        try {
          blob = await encodeAnimatedWebP(gif, controller.signal);
        } catch (err) {
          if (controller.signal.aborted) return;
          // Stop frames still encoding from reporting progress.
          controller.abort();
          // Nothing has been uploaded. Say what went wrong, and let the
          // next Apply use a still image instead.
          console.error("GIF encode failed; falling back to static crop", err);
          setGif(null);
          setProblem(GIF_DAMAGED);
          return;
        } finally {
          encodingRef.current = null;
        }
        setEncodeProgress(null);
        await onApply(blob);
        return;
      }

      const img = new Image();
      const loaded = await new Promise<boolean>(resolve => {
        img.onload = () => resolve(true);
        img.onerror = () => resolve(false);
        img.src = imageSrc;
      });
      if (!loaded) {
        setProblem(IMAGE_UNREADABLE);
        return;
      }

      const canvas = document.createElement("canvas");
      canvas.width = OUTPUT_SIZE;
      canvas.height = OUTPUT_SIZE;
      const ctx = canvas.getContext("2d")!;
      applyCropTransform(ctx, naturalSize.w, naturalSize.h);
      ctx.drawImage(img, 0, 0);

      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(b => (b ? resolve(b) : reject(new Error("Export failed"))), "image/webp", 0.9),
      );

      await onApply(blob);
    } finally {
      applyingRef.current = false;
      setApplying(false);
      setEncodeProgress(null);
    }
  }

  // Closing is allowed while frames are being encoded (unmounting stops the
  // work), but not once the result is being uploaded.
  function handleClose() {
    if (applying && !encodingRef.current) return;
    onClose();
  }

  const cx = CONTAINER_W / 2;
  const cy = CONTAINER_H / 2;
  const maxScale = minScale * 4;
  const sliderPct = (scale - minScale) / (maxScale - minScale);

  return (
    <Dialog open onOpenChange={open => { if (!open) handleClose(); }}>
      <DialogContent className="sm:max-w-[380px] gap-4">
        <DialogHeader>
          <DialogTitle>Edit Image</DialogTitle>
        </DialogHeader>

        {/* Crop area */}
        <div
          ref={containerRef}
          role="application"
          tabIndex={0}
          aria-label="Reposition image. Use the arrow keys to pan; hold Shift for larger steps."
          className="relative overflow-hidden bg-black rounded cursor-move select-none mx-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          style={{ width: CONTAINER_W, height: CONTAINER_H, touchAction: "none" }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onKeyDown={handleKeyDown}
          onWheel={e => {
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.08 : 1 / 1.08;
            const newScale = Math.min(maxScale, Math.max(minScale, scale * factor));
            const newOffset = zoomAround(0, 0, scale, newScale, offset);
            setScale(newScale);
            setOffset(clampOffset(newOffset.x, newOffset.y, newScale, naturalSize.w, naturalSize.h, rotation));
          }}
        >
          {imageSrc && (
            <img
              src={imageSrc}
              onLoad={handleImageLoad}
              style={{
                position: "absolute",
                width: naturalSize.w * scale,
                height: naturalSize.h * scale,
                maxWidth: "none",
                top: cy - (naturalSize.h * scale) / 2 + offset.y,
                left: cx - (naturalSize.w * scale) / 2 + offset.x,
                transformOrigin: "center",
                transform: `rotate(${rotation}deg)`,
                pointerEvents: "none",
                userSelect: "none",
              }}
              draggable={false}
              alt=""
            />
          )}

          {/* Dim overlay with cutout + white border. Cutout shape follows the
              `shape` prop; the bounding box is the same square either way. */}
          <svg
            className="absolute inset-0 pointer-events-none"
            width={CONTAINER_W}
            height={CONTAINER_H}
          >
            <defs>
              <mask id="avatarCropMask">
                <rect width={CONTAINER_W} height={CONTAINER_H} fill="white" />
                {shape === "square" ? (
                  <rect x={cx - CIRCLE_R} y={cy - CIRCLE_R} width={CIRCLE_R * 2} height={CIRCLE_R * 2} fill="black" />
                ) : (
                  <circle cx={cx} cy={cy} r={CIRCLE_R} fill="black" />
                )}
              </mask>
            </defs>
            <rect
              width={CONTAINER_W}
              height={CONTAINER_H}
              fill="rgba(0,0,0,0.55)"
              mask="url(#avatarCropMask)"
            />
            {shape === "square" ? (
              <rect x={cx - CIRCLE_R} y={cy - CIRCLE_R} width={CIRCLE_R * 2} height={CIRCLE_R * 2} fill="none" stroke="white" strokeWidth="2" />
            ) : (
              <circle cx={cx} cy={cy} r={CIRCLE_R} fill="none" stroke="white" strokeWidth="2" />
            )}
          </svg>
        </div>

        {/* Zoom slider + rotate */}
        <div className="flex items-center gap-3 px-1 pt-2">
          <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <Slider
            min={0}
            max={100}
            step={1}
            value={[Math.round(sliderPct * 100)]}
            onValueChange={([v]) => handleSliderChange(v / 100)}
            className="flex-1"
          />
          <ImageIcon className="size-5 shrink-0 text-muted-foreground" />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
            onClick={handleRotate}
            title="Rotate 90°"
          >
            <RotateCw className="size-4" />
          </Button>
        </div>

        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}

        <DialogFooter className="sm:justify-between">
          <Button type="button" variant="ghost" onClick={handleReset} disabled={applying}>
            Reset
          </Button>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={handleClose} disabled={applying && !encodeProgress}>
              Cancel
            </Button>
            {/* Fixed width while counting, so Cancel stays put. */}
            <Button type="button" className={encodeProgress ? "min-w-42" : undefined} onClick={handleApply} disabled={applying || gifDecoding || !imageSrc}>
              {gifDecoding
                ? "Decoding…"
                : encodeProgress
                  ? `Encoding ${encodeProgress.done}/${encodeProgress.total}…`
                  : applying
                    ? "Applying…"
                    : "Apply"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
