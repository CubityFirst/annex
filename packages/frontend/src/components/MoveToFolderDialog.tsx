import { useMemo } from "react";
import { Folder, House } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { folderPathLabel, type MoveFolderLike } from "@/lib/fileManager";
import { cn } from "@/lib/utils";

interface MoveToFolderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What is being moved, for the title. */
  name: string | undefined;
  projectName: string;
  /** Where it is now; that row is marked and can't be picked. */
  currentFolderId: string | null;
  /** Folders on offer, or null while they load. */
  folders: MoveFolderLike[] | null;
  /** Shown when there are no folders on offer. */
  emptyText?: string;
  moving: boolean;
  onMove: (folderId: string | null) => void;
}

/** Folder picker for moving a doc, file or folder: the top level, then every
 *  folder with its full path. */
export function MoveToFolderDialog({ open, onOpenChange, name, projectName, currentFolderId, folders, emptyText, moving, onMove }: MoveToFolderDialogProps) {
  // Sorted by path, so siblings group together and duplicate names in
  // different branches stay tellable apart.
  const destinations = useMemo(() => {
    const all = folders ?? [];
    const byId = new Map(all.map(f => [f.id, f]));
    return all
      .map(f => ({ id: f.id, label: folderPathLabel(all, f, byId) }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" }));
  }, [folders]);

  const row = (id: string | null, label: string, Icon: typeof Folder) => {
    const current = id === currentFolderId;
    return (
      <button
        key={id}
        type="button"
        disabled={moving || current}
        aria-current={current ? "location" : undefined}
        onClick={() => onMove(id)}
        title={id === null ? undefined : label}
        className={cn(
          "flex min-h-11 items-center gap-2 rounded-sm px-2 py-2 text-left text-sm hover:bg-muted disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring md:min-h-9",
          current ? "text-muted-foreground disabled:hover:bg-transparent" : "disabled:opacity-50",
        )}
      >
        <Icon className="h-4 w-4 shrink-0 text-primary/70" aria-hidden="true" />
        <span className="truncate">{label}</span>
        {current && <span className="ml-auto shrink-0 pl-2 text-xs text-muted-foreground">Current location</span>}
      </button>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Opened from a menu while the folder list is still loading, so Radix's
          default lands a focus ring on the close button. */}
      <DialogContent className="sm:max-w-sm" onOpenAutoFocus={e => { e.preventDefault(); (e.currentTarget as HTMLElement).focus(); }}>
        <DialogHeader>
          <DialogTitle>Move "{name}"</DialogTitle>
          <DialogDescription>Choose a destination folder.</DialogDescription>
        </DialogHeader>
        <div className="flex max-h-72 flex-col gap-1 overflow-y-auto">
          {folders === null ? (
            <div className="flex flex-col gap-1.5 py-1">
              {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-9 w-full" />)}
            </div>
          ) : (
            <>
              {row(null, `${projectName} (home)`, House)}
              {destinations.map(({ id, label }) => row(id, label, Folder))}
              {destinations.length === 0 && emptyText && (
                <p className="px-2 py-2 text-sm text-muted-foreground">{emptyText}</p>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
