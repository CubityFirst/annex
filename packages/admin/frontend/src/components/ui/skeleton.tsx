import { cn } from "@/lib/utils";

function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("animate-pulse rounded-md bg-accent", className)}
      {...props}
    />
  );
}

// Loading placeholder for a list: `count` full-width rows of the given height.
function SkeletonRows({ count, className }: { count: number; className: string }) {
  return (
    <div className="space-y-2">
      {Array.from({ length: count }, (_, i) => <Skeleton key={i} className={cn("w-full", className)} />)}
    </div>
  );
}

export { Skeleton, SkeletonRows };
