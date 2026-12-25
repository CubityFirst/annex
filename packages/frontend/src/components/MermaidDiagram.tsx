import { useEffect, useRef, useState } from "react";
import type { Mermaid } from "mermaid";

// Mermaid is ~heavy (Cytoskeleton/d3/dagre). Load it once, lazily, on the
// first diagram the user actually views so it stays out of the main bundle.
let _mermaid: Mermaid | null = null;
let _loading: Promise<Mermaid> | null = null;

function loadMermaid(): Promise<Mermaid> {
  if (_mermaid) return Promise.resolve(_mermaid);
  if (_loading) return _loading;
  _loading = import("mermaid").then(({ default: m }) => {
    _mermaid = m;
    return m;
  });
  return _loading;
}

// "dark" on screen, in both app themes; "neutral" on a light PDF page.
type DiagramTheme = "dark" | "neutral";

// Mermaid has one theme setting for the whole page, so diagrams are drawn one
// at a time, each after setting its own.
let _theme: DiagramTheme | null = null;
let _lastRender: Promise<unknown> = Promise.resolve();

function renderDiagram(id: string, code: string, theme: DiagramTheme): Promise<{ svg: string }> {
  const result = _lastRender.then(loadMermaid).then((m) => {
    if (_theme !== theme) {
      m.initialize({
        startOnLoad: false,
        theme,
        // User-authored diagram source - keep mermaid's DOMPurify sanitization
        // and block inline event handlers / foreignObject script vectors.
        securityLevel: "strict",
        fontFamily: "inherit",
      });
      _theme = theme;
    }
    return m.render(id, code);
  });
  _lastRender = result.catch(() => { /* reported to this caller, not the next */ });
  return result;
}

// mermaid.render() needs a DOM-id-safe, document-unique handle for the
// temporary node it mounts while measuring. useId() is unique per React tree
// but separate CodeMirror widget roots can repeat ids, so add a global counter.
let _seq = 0;

interface MermaidDiagramProps {
  code: string;
  theme?: DiagramTheme;
}

/** Renders a ```mermaid fenced block as an SVG diagram. */
export function MermaidDiagram({ code, theme = "dark" }: MermaidDiagramProps) {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const idRef = useRef<string>(`mermaid-${++_seq}`);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    renderDiagram(idRef.current, code, theme)
      .then(({ svg }) => {
        if (!cancelled) setSvg(svg);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setSvg(null);
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [code, theme]);

  if (error !== null) {
    return (
      <div data-print-state="failed" className="not-prose relative my-4">
        <div className="rounded-t-md border border-b-0 border-red-500/40 bg-red-500/10 px-3 py-1.5 text-xs text-red-300">
          Mermaid diagram error: {error}
        </div>
        <pre className="overflow-x-auto rounded-b-md border border-border bg-card p-4 text-sm text-foreground/85">
          <code>{code}</code>
        </pre>
      </div>
    );
  }

  if (svg === null) {
    // First-paint placeholder while the mermaid chunk loads / renders.
    return (
      <div data-print-state="pending" className="not-prose my-4 rounded-md border border-border bg-card px-4 py-6 text-center text-sm text-muted-foreground">
        Rendering diagram…
      </div>
    );
  }

  return (
    <div
      className="cm-mermaid not-prose my-4 flex justify-center overflow-x-auto rounded-md border border-border bg-card p-4"
      // mermaid sanitizes its own output via DOMPurify (securityLevel: strict).
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
