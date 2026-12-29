import type { LucideProps } from "lucide-react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

/** The app's one loading spinner. 16px and muted by default; pass
 *  `text-current` inside a filled button so it follows the button's text.
 *  Announced as "Loading"; pass `aria-hidden` inside a labelled button, or beside
 *  text that already says so (put `role="status"` on the wrapper instead). */
export function Spinner({ className, ...props }: LucideProps) {
  const hidden = props["aria-hidden"] === true || props["aria-hidden"] === "true";
  return (
    <Loader2
      role={hidden ? undefined : "status"}
      aria-label={hidden ? undefined : "Loading"}
      className={cn("size-4 animate-spin text-muted-foreground", className)}
      {...props}
    />
  );
}
