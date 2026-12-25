import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

const CHUNK = 25;
/** Lists up to this long are rendered in one go. */
const WHOLE = 100;
const MARGIN = "400px 0px";

/**
 * The rows of a list that can be long. Rows near the screen render at once; the
 * rest follow in the background, without holding up the page. In the end every
 * row is in the document, so find-in-page and screen readers reach all of them.
 * `rowHeight` is the height assumed for rows that haven't been shown yet.
 */
export function RowChunks<T>({ items, rowHeight, children }: { items: T[]; rowHeight: number; children: (item: T, index: number) => ReactNode }) {
  if (items.length <= WHOLE) return <>{items.map(children)}</>;
  const chunks: ReactNode[] = [];
  for (let start = 0; start < items.length; start += CHUNK) {
    const rows = items.slice(start, start + CHUNK);
    chunks.push(
      <Chunk key={start} first={start === 0} height={rows.length * rowHeight}>
        {() => rows.map((item, i) => children(item, start + i))}
      </Chunk>,
    );
  }
  return <>{chunks}</>;
}

function Chunk({ first, height, children }: { first: boolean; height: number; children: () => ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(first);
  useEffect(() => {
    const observer = new IntersectionObserver(entries => setNear(entries.at(-1)!.isIntersecting), { rootMargin: MARGIN });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  const later = useDeferredValue<(() => ReactNode) | null>(children, null);
  const render = near ? children : later;
  const rows = useMemo(() => render?.(), [render]);
  return (
    // The browser skips layout and drawing for a chunk that is off screen. A
    // row is only the list's last, without a line below it, in the last chunk.
    <div
      ref={ref}
      role="rowgroup"
      className="[content-visibility:auto] [&:not(:last-child)>.border-b:last-child]:border-b"
      style={{ containIntrinsicBlockSize: `auto ${height}px`, minHeight: rows ? undefined : height }}
    >
      {rows}
    </div>
  );
}
