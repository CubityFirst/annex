import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

/** Centred "Loading…", shown while a route's chunk or its first data loads. */
export function PageLoading({ className }: { className?: string }) {
  return (
    <div role="status" className={cn("flex h-screen items-center justify-center gap-2 text-sm text-muted-foreground", className)}>
      <Spinner aria-hidden /> Loading…
    </div>
  );
}
