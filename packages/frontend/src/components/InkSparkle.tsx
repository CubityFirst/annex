import { Sparkles } from "lucide-react";

// Sparkles icon with a gradient stroke matching the Ink avatar ring's three
// hues. The `ink-icon` class hue-rotates the whole SVG so the gradient cycles
// through the spectrum.
export function InkSparkle({ className }: { className?: string }) {
  return (
    <Sparkles className={className} stroke="url(#ink-sparkle-stroke)" aria-hidden>
      <defs>
        <linearGradient id="ink-sparkle-stroke" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="hsl(45 100% 60%)" />
          <stop offset="50%" stopColor="hsl(320 80% 60%)" />
          <stop offset="100%" stopColor="hsl(200 80% 55%)" />
        </linearGradient>
      </defs>
    </Sparkles>
  );
}
