import type { ElementType, ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The page title's type. Exported for headers with their own layout (profile). */
export const PAGE_TITLE = "text-[1.75rem] font-semibold leading-tight tracking-tight";

/**
 * The top of an in-app page: title, one muted line, and the page's actions.
 * Fixes the spacing every page shares - 4px title to description, 32px header
 * to content - and drops the actions under the title below sm, so they never
 * squeeze it.
 */
export function PageHeader({
  title,
  description,
  leading,
  icon,
  badge,
  actions,
  as: Heading = "h1",
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  /** A tile beside the whole title block (an IconTile). */
  leading?: ReactNode;
  /** A bare glyph on the title line. */
  icon?: ReactNode;
  /** Sits after the title: a role badge, a colour chip. */
  badge?: ReactNode;
  actions?: ReactNode;
  as?: ElementType;
  className?: string;
}) {
  return (
    <div className={cn("mb-8 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between", className)}>
      <div className="flex min-w-0 items-center gap-3">
        {leading}
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2.5">
            {icon}
            <Heading className={cn(PAGE_TITLE, "line-clamp-2 min-w-0 [overflow-wrap:anywhere]")}>{title}</Heading>
            {badge}
          </div>
          {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}
