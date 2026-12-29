import type { HTMLAttributes } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const iconTileVariants = cva("flex shrink-0 items-center justify-center overflow-hidden", {
  variants: {
    size: {
      default: "size-8 rounded-md [&>svg]:size-4",
      lg:      "size-10 rounded-lg [&>svg]:size-5",
    },
    tone: {
      default: "bg-primary/10 text-foreground/80",
      warning: "bg-amber-500/10 text-amber-600 dark:text-amber-500",
    },
  },
  defaultVariants: { size: "default", tone: "default" },
});

/** The square mark that identifies a site, organization or file. `default`
 *  (32px) in cards and rows, `lg` (40px) in a header or embed. A tint, never an
 *  outline: an outlined square reads as a button. A span, so it can sit inside
 *  a button. */
export function IconTile({ size, tone, className, ...props }: HTMLAttributes<HTMLSpanElement> & VariantProps<typeof iconTileVariants>) {
  return <span className={cn(iconTileVariants({ size, tone }), className)} {...props} />;
}
