import { isValidElement, useState, useEffect, useCallback, useRef, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { canHighlight, highlightCode, loadHighlighter } from "@/lib/shiki";
import { colorNearViewport, isLongCode, longCodeHtml } from "@/lib/longCode";
import { Button } from "@/components/ui/button";
import { DiceRoll } from "@/components/DiceRoll";
import { MermaidDiagram } from "@/components/MermaidDiagram";

interface CodeBlockProps {
  lang: string;
  code: string;
  /** Extra classes for the block container - e.g. a max-height + scroll cap when
   *  previewing a whole file rather than an inline fence. */
  className?: string;
  /** Colour long code only near the screen, so it can't freeze the tab. Not for
   *  code that ends up in the PDF export, which copies elements: these colours
   *  aren't in them. */
  colorOnScroll?: boolean;
}

/**
 * Fenced code block entry point. Routes ```mermaid blocks to a rendered
 * diagram and everything else to the Shiki highlighter. Kept hook-free so the
 * routing branch can't reorder hooks across renders.
 */
export function CodeBlock({ lang, code, className, colorOnScroll }: CodeBlockProps) {
  if (lang === "mermaid") {
    return <MermaidDiagram code={code} />;
  }
  return <ShikiCodeBlock lang={lang} code={code} className={className} colorOnScroll={colorOnScroll} />;
}

/** Highlighted fenced code block using Shiki (vitesse light/dark on the card surface). */
function ShikiCodeBlock({ lang, code, className, colorOnScroll = false }: CodeBlockProps) {
  const long = colorOnScroll && isLongCode(code, lang);
  const render = () => !canHighlight(lang) ? null : long ? longCodeHtml(code) : highlightCode(code, lang);
  const [html, setHtml] = useState<string | null>(render);
  const hostRef = useRef<HTMLDivElement>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    // If highlighter wasn't ready on first render, wait for it then re-render.
    if (html !== null) return;
    loadHighlighter(lang).then(() => setHtml(render()), () => setUnavailable(true));
  }, [code, lang]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (long && html && hostRef.current) return colorNearViewport(hostRef.current, lang);
  }, [long, html, lang]);

  const copy = useCallback(() => {
    navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }, [code]);

  const copyButton = (
    <Button
      size="icon"
      variant="ghost"
      onClick={copy}
      className="pdf-print-hide absolute top-2 right-2 h-7 w-7 text-muted-foreground hover:text-foreground hover:bg-accent"
      aria-label={copied ? "Copied" : "Copy code"}
    >
      {copied ? (
        <Check className="h-3.5 w-3.5" aria-hidden="true" />
      ) : (
        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
      )}
      <span role="status" aria-live="polite" className="sr-only">
        {copied ? "Copied to clipboard" : ""}
      </span>
    </Button>
  );

  if (html) {
    return (
      <div className={`not-prose relative my-4 rounded-lg text-sm [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:border-border [&_pre]:!bg-card [&_pre]:p-4 [&_pre]:leading-relaxed ${className ?? ""}`}>
        {/* Shiki escapes all user code content - safe to set innerHTML */}
        <div ref={hostRef} dangerouslySetInnerHTML={{ __html: html }} />
        {copyButton}
      </div>
    );
  }

  // Plain fallback shown only on the very first page load before Shiki is ready,
  // or if it couldn't be loaded.
  return (
    <div data-print-state={unavailable ? undefined : "pending"} className={`not-prose relative my-4 ${className ?? ""}`}>
      <pre className="overflow-x-auto rounded-md border border-border bg-card p-4 text-sm text-foreground/85">
        <code>{code}</code>
      </pre>
      {copyButton}
    </div>
  );
}

/**
 * Drop-in replacement for react-markdown's `code` component.
 * Renders fenced code blocks with Shiki and inline code as-is.
 */
export function MarkdownCode({
  className,
  children,
  ...props
}: React.ComponentPropsWithoutRef<"code"> & { node?: unknown }) {
  const match = /language-(\w+)/.exec(className ?? "");

  if (match) {
    // Fenced code block
    return <CodeBlock lang={match[1]} code={String(children).replace(/\n$/, "")} />;
  }

  // Inline dice roller: `dice: 3d6+4`
  if (typeof children === "string" && children.startsWith("dice:")) {
    return <DiceRoll notation={children.slice(5).trim()} />;
  }

  // Inline code
  return (
    <code
      className="rounded bg-zinc-700/50 px-1 py-0.5 text-[0.875em] text-zinc-200"
      {...props}
    >
      {children as ReactNode}
    </code>
  );
}

/**
 * react-markdown's `pre` component for the PDF copy. A fenced block draws its
 * own box, so it must not sit in the page's `<pre>` too: that adds a dark frame
 * and a monospace font, which is wider than the one diagram labels were
 * measured in and cuts them off.
 */
export function PrintCodeBlock({ children }: { children?: ReactNode }) {
  if (!isValidElement<{ className?: string; children?: ReactNode }>(children)) return <pre>{children}</pre>;
  const lang = /language-(\w+)/.exec(children.props.className ?? "")?.[1] ?? "text";
  const code = String(children.props.children ?? "").replace(/\n$/, "");
  if (lang !== "mermaid") return <CodeBlock lang={lang} code={code} />;
  // The export's theme is picked after this is drawn, so draw both.
  return (
    <>
      <div className="dark:hidden"><MermaidDiagram code={code} theme="neutral" /></div>
      <div className="hidden dark:block"><MermaidDiagram code={code} /></div>
    </>
  );
}
