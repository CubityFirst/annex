import { Component, Suspense, lazy, type ComponentType, type ReactNode } from "react";

interface Options<P> {
  /** Both stand in for the component, so give them its size: nothing should
   *  move when one replaces the other. */
  loading: ReactNode;
  failed: ReactNode;
  /** After a failed load, a change of this value tries again. */
  retryOn?: (props: P) => unknown;
}

/** A large component inside a page, in its own chunk. If the chunk can't load,
 *  `failed` takes its place: the page around it may hold unsaved edits, so this
 *  never reloads (unlike lazyRoute) or reaches the page's ErrorBoundary. A new
 *  mount tries again, though Chromium remembers a missing chunk until the page
 *  is reloaded. */
export function lazyInPlace<P extends object>(
  load: () => Promise<ComponentType<P>>,
  { loading, failed, retryOn }: Options<P>,
) {
  let loaded: ComponentType<P> | null = null;

  const loadOnce = () =>
    load().then(Loaded => {
      loaded = Loaded;
      return { default: Loaded };
    });

  // A lazy component remembers a failed load forever, so every attempt gets its own.
  const pick = (): ComponentType<P> => loaded ?? (lazy(loadOnce) as unknown as ComponentType<P>);

  interface State { Content: ComponentType<P>; failed: boolean }

  return class LazyInPlace extends Component<P, State> {
    /** Start loading before the component is drawn, e.g. alongside its data. */
    static preload(): void {
      loadOnce().catch(() => { /* drawing it tries again and handles it */ });
    }

    static getDerivedStateFromError(): Partial<State> {
      return { failed: true };
    }

    state: State = { Content: pick(), failed: false };

    componentDidMount() {
      // React holds back content that replaces a fallback for up to 300 ms.
      // An ordinary update isn't held back, so the content shows once it's ready.
      if (!loaded) loadOnce().then(() => this.forceUpdate(), () => {});
    }

    componentDidUpdate(prev: P) {
      if (this.state.failed && retryOn && retryOn(prev) !== retryOn(this.props)) {
        this.setState({ Content: pick(), failed: false });
      }
    }

    render() {
      const { Content } = this.state;
      if (this.state.failed) return failed;
      return <Suspense fallback={loading}><Content {...this.props} /></Suspense>;
    }
  };
}
