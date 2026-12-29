import { CloudOff, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PAGE_TITLE } from "@/components/ui/page-header";
import { cn } from "@/lib/utils";

/** A public page that couldn't be fetched, as opposed to one that isn't there. */
export function LoadFailed() {
  return (
    <div role="alert" className="flex min-h-screen w-full justify-center bg-background px-4 py-[16vh] text-foreground">
      <div className="w-full max-w-md">
        <CloudOff className="size-5 text-muted-foreground" aria-hidden="true" />
        <h1 className={cn("mt-4", PAGE_TITLE)}>Couldn’t load this page</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">Check your connection and try again.</p>
        <Button onClick={() => window.location.reload()} className="mt-6 gap-1.5">
          <RotateCw className="size-3.5" aria-hidden="true" />
          Try again
        </Button>
      </div>
    </div>
  );
}
