import type { ElementType, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** The "nothing here" state: a dashed panel with a muted 20px icon, a
 *  medium-weight line, an optional muted hint and an optional action centred
 *  below. Use it whenever a page, list or section has nothing to show.
 *
 *  `size="compact"` is the inline variant for a secondary sub-list inside a
 *  section that has other content (invite links under Members, API keys
 *  above the usage hint): a single ~56px dashed row with the icon and text on
 *  the left and the action right-aligned. Keep the default tall panel where
 *  the empty state is the section's main content (recycle bin, favourites). */
export function EmptyState({
  icon: Icon,
  title,
  titleAs: Title = "p",
  hint,
  action,
  size = "default",
  className,
}: {
  icon: LucideIcon;
  title: ReactNode;
  /** "h1" when the empty state is the whole page (not found). */
  titleAs?: ElementType;
  hint?: ReactNode;
  action?: ReactNode;
  size?: "default" | "compact";
  className?: string;
}) {
  if (size === "compact") {
    return (
      <div className={cn("panel-empty flex min-h-14 items-center justify-between gap-4 px-4 py-2", className)}>
        <div className="flex min-w-0 items-center gap-3">
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="flex min-w-0 flex-col">
            <Title className="text-sm font-medium">{title}</Title>
            {hint && <p className="text-pretty text-[13px] leading-snug text-muted-foreground">{hint}</p>}
          </div>
        </div>
        {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
      </div>
    );
  }
  return (
    <div className={cn("panel-empty flex flex-col items-center px-6 py-10 text-center", className)}>
      <Icon className="mb-3 size-5 text-muted-foreground" aria-hidden />
      <Title className="text-sm font-medium">{title}</Title>
      {hint && <p className="mt-1 text-pretty text-sm text-muted-foreground">{hint}</p>}
      {action && <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{action}</div>}
    </div>
  );
}
