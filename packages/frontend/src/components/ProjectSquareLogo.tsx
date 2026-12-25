import { useState, useEffect, type ReactNode } from "react";
import { BookOpen } from "lucide-react";
import { cn } from "@/lib/utils";
import { getToken } from "@/lib/auth";
import type { LogoVariant } from "@/lib/siteLogo";

interface Props {
  projectId: string;
  /** ISO timestamp from `projects.logo_square_updated_at`. Null/undefined means no square logo uploaded - render the BookOpen fallback. */
  logoSquareUpdatedAt: string | null | undefined;
  /** Tailwind size classes for both the `<img>` and the BookOpen fallback (e.g. "h-4 w-4"). */
  className?: string;
  /** Rendered when there's no logo (default: a BookOpen icon). When given,
   *  nothing renders while an uploaded logo is still loading, so the
   *  fallback never flashes before the image. */
  fallback?: ReactNode;
}

// Module-scoped cache of resolved blob URLs keyed by project, variant and upload time.
// Without this, mounting N copies of the sidebar / switching routes refetches
// the same logo. Browser HTTP cache helps after the first load but the fetch
// still incurs an auth round-trip; the blob URL is reusable for the lifetime
// of the tab.
const blobUrlCache = new Map<string, string>();
const inflight = new Map<string, Promise<string | null>>();

const cacheKey = (projectId: string, variant: LogoVariant, updatedAt: string) => `${projectId}|${variant}|${updatedAt}`;

function fetchLogoBlobUrl(projectId: string, variant: LogoVariant, updatedAt: string): Promise<string | null> {
  const key = cacheKey(projectId, variant, updatedAt);
  const cached = blobUrlCache.get(key);
  if (cached) return Promise.resolve(cached);
  const existing = inflight.get(key);
  if (existing) return existing;

  const token = getToken();
  if (!token) return Promise.resolve(null);
  const p = fetch(`/api/projects/${projectId}/logo/${variant}?v=${encodeURIComponent(updatedAt)}`, {
    headers: { Authorization: `Bearer ${token}` },
  })
    .then(r => r.ok ? r.blob() : null)
    .then(blob => {
      if (!blob) return null;
      const url = URL.createObjectURL(blob);
      blobUrlCache.set(key, url);
      return url;
    })
    .catch(() => null)
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Blob URL of an uploaded site logo: `src` is null while it loads and when
 *  there is none; `failed` is true when an uploaded logo could not be loaded. */
export function useProjectLogo(projectId: string, variant: LogoVariant, updatedAt: string | null | undefined) {
  const [src, setSrc] = useState<string | null>(() => {
    if (!updatedAt) return null;
    return blobUrlCache.get(cacheKey(projectId, variant, updatedAt)) ?? null;
  });
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!updatedAt) {
      setSrc(null);
      setFailed(false);
      return;
    }
    let cancelled = false;
    fetchLogoBlobUrl(projectId, variant, updatedAt).then(url => {
      if (!cancelled) { setSrc(url); setFailed(!url); }
    });
    return () => { cancelled = true; };
  }, [projectId, variant, updatedAt]);

  return { src, failed };
}

export function ProjectSquareLogo({ projectId, logoSquareUpdatedAt, className, fallback }: Props) {
  const { src, failed } = useProjectLogo(projectId, "square", logoSquareUpdatedAt);

  if (logoSquareUpdatedAt && src) {
    return <img src={src} alt="" className={cn("shrink-0 rounded object-cover", className)} />;
  }
  if (fallback !== undefined) return logoSquareUpdatedAt && !failed ? null : <>{fallback}</>;
  return <BookOpen className={cn("shrink-0", className)} />;
}
