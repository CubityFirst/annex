import { Component, Suspense, lazy, type ComponentType } from "react";
import type { GraphViewProps } from "@/components/GraphView";
import { loadGraphView } from "@/components/loadGraphView";

// GraphView and its drawing library are large, so they load only when a graph
// is about to be drawn. Import this instead of GraphView (types: `import type`).

let loaded: ComponentType<GraphViewProps> | null = null;

const load = () =>
  loadGraphView().then(GraphView => {
    loaded = GraphView;
    return { default: GraphView };
  });

// A lazy component remembers a failed load forever, so every attempt gets its own.
const pick = () => loaded ?? lazy(load);

/** Start loading alongside the graph's data, so the graph isn't drawn later. */
export function preloadGraphView(): void {
  load().catch(() => { /* LazyGraphView tries again and handles it */ });
}

interface State {
  GraphView: ComponentType<GraphViewProps>;
  failed: boolean;
}

/** GraphView in its own chunk. A graph that can't load says so inside its own
 *  box: the page around it may hold unsaved edits, so it never reloads or
 *  reaches the page's ErrorBoundary. Other data or a new mount tries again,
 *  though Chromium remembers a missing chunk until the page is reloaded. */
export class LazyGraphView extends Component<GraphViewProps, State> {
  state: State = { GraphView: pick(), failed: false };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  componentDidMount() {
    // React holds back content that replaces a fallback for up to 300 ms.
    // An ordinary update isn't held back, so the graph shows once it's ready.
    if (!loaded) load().then(() => this.forceUpdate(), () => {});
  }

  componentDidUpdate(prev: GraphViewProps) {
    if (this.state.failed && prev.data !== this.props.data) {
      this.setState({ GraphView: pick(), failed: false });
    }
  }

  render() {
    const { GraphView, failed } = this.state;
    if (failed) return <GraphMessage className="text-destructive">Failed to load graph.</GraphMessage>;
    return (
      <Suspense fallback={<GraphMessage className="text-muted-foreground">Loading graph…</GraphMessage>}>
        <GraphView {...this.props} />
      </Suspense>
    );
  }
}

// Fills the same box as the graph, so nothing moves when one replaces the other.
function GraphMessage({ className, children }: { className: string; children: string }) {
  return (
    <div className="flex h-full w-full items-center justify-center">
      <p className={`text-sm ${className}`}>{children}</p>
    </div>
  );
}
