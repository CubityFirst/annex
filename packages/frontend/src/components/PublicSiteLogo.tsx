import { Globe } from "lucide-react";
import { cn } from "@/lib/utils";

/** A published site's square logo, or a globe when it has none. The size
 *  classes are separate because the globe is drawn slightly smaller. */
export function PublicSiteLogo({ site, className, iconClassName }: {
  site: { id: string; logoSquareUpdatedAt: string | null };
  className: string;
  iconClassName: string;
}) {
  if (!site.logoSquareUpdatedAt) return <Globe className={cn("shrink-0 text-muted-foreground", iconClassName)} />;
  return (
    <img
      src={`/api/public/projects/${site.id}/logo/square?v=${encodeURIComponent(site.logoSquareUpdatedAt)}`}
      alt=""
      className={cn("shrink-0 rounded object-cover", className)}
    />
  );
}
