import type { ComponentPropsWithoutRef, ElementType } from "react";
import { cn } from "@/lib/utils";

/** The small uppercase label above a list, rail or group. Exported for parts
 *  that bring their own element (SheetTitle). */
export const SECTION_LABEL = "text-[11px] font-medium uppercase tracking-wider text-muted-foreground";

export function SectionLabel<T extends ElementType = "p">({
  as,
  className,
  ...props
}: { as?: T; className?: string } & Omit<ComponentPropsWithoutRef<T>, "as" | "className">) {
  const Comp: ElementType = as ?? "p";
  return <Comp className={cn(SECTION_LABEL, className)} {...props} />;
}
