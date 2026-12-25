import type { GraphViewProps } from "@/components/GraphView";
import { loadGraphView } from "@/components/loadGraphView";
import { lazyInPlace } from "@/lib/lazyInPlace";

/** GraphView and its drawing library are large, so they load only when a graph
 *  is about to be drawn. Import this instead of GraphView (types: `import type`). */
export const LazyGraphView = lazyInPlace<GraphViewProps>(loadGraphView, {
  loading: <GraphMessage className="text-muted-foreground">Loading graph…</GraphMessage>,
  failed: <GraphMessage className="text-destructive">Failed to load graph.</GraphMessage>,
  retryOn: props => props.data,
});

/** Start loading alongside the graph's data, so the graph isn't drawn later. */
export const preloadGraphView = LazyGraphView.preload;

// Fills the same box as the graph, so nothing moves when one replaces the other.
function GraphMessage({ className, children }: { className: string; children: string }) {
  return (
    <div className="flex h-full w-full items-center justify-center">
      <p className={`text-sm ${className}`}>{children}</p>
    </div>
  );
}
