import type { LucideProps } from "lucide-react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

/** The app's one loading spinner. 16px and muted by default; pass
 *  `text-current` inside a filled button so it follows the button's text.
 *  Announced as "Loading"; pass `aria-hidden` when visible text already says so. */
export function Spinner({ className, ...props }: LucideProps) {
  return (
    <Loader2
      role="status"
      aria-label="Loading"
      className={cn("size-4 animate-spin text-muted-foreground", className)}
      {...props}
    />
  );
}
