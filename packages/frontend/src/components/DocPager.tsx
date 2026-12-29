import { ChevronLeft, ChevronRight } from "lucide-react";

const CARD_CLASS = "flex w-[calc(50%-8px)] flex-col gap-0.5 rounded-xl border border-border bg-card p-4 card-interactive";

/** Previous / Next cards under a document, following the order of `docs`. */
export function DocPager({ docs, currentId, onOpen }: {
  docs: { id: string; title: string }[];
  currentId: string | undefined;
  onOpen: (docId: string) => void;
}) {
  const idx = docs.findIndex(d => d.id === currentId);
  if (idx === -1 || docs.length < 2) return null;
  const prev = docs[idx - 1];
  const next = docs[idx + 1];
  return (
    <div className="not-prose mt-12 flex justify-between gap-4">
      {prev ? (
        <button onClick={() => onOpen(prev.id)} className={`${CARD_CLASS} text-left`}>
          <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <ChevronLeft className="h-3.5 w-3.5" /> Previous
          </span>
          <span className="text-sm font-medium text-foreground truncate">{prev.title}</span>
        </button>
      ) : <div />}
      {next ? (
        <button onClick={() => onOpen(next.id)} className={`${CARD_CLASS} text-right items-end ml-auto`}>
          <span className="flex items-center justify-end gap-1.5 text-xs font-medium text-muted-foreground">
            Next <ChevronRight className="h-3.5 w-3.5" />
          </span>
          <span className="text-sm font-medium text-foreground truncate">{next.title}</span>
        </button>
      ) : <div />}
    </div>
  );
}
