import { Button } from "@/components/ui/button";

// Shown in place of a cursor-paged list that failed to load, so a failure
// never reads as "nothing found".
export function ListLoadError({ pager }: { pager: { error: string | null; refresh: () => void } }) {
  return (
    <div className="flex flex-col items-center gap-3 py-6">
      <p className="text-center text-sm text-destructive">{pager.error}</p>
      <Button size="sm" variant="outline" onClick={() => pager.refresh()}>
        Retry
      </Button>
    </div>
  );
}
