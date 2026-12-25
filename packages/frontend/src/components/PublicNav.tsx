// The page list in a published site's sidebar. Built to cost nothing when the
// reader moves between pages: every row is memoised, and only the folders that
// hold the old or the new page are told which page is open.

import { memo, useMemo, useState, type MouseEvent } from "react";
import { ChevronRight, FileText, Folder, House } from "lucide-react";
import { FileTypeIcon } from "@/components/FileTypeIcon";
import type { NavDoc, NavFile, NavFolder, NavIndex } from "@/lib/publicNav";

// Nesting matches the app sidebar (SidebarPageTree): each open folder's
// children sit in a wrapper with a plain vertical guide line
// (`ml-3 border-l border-border pl-1`) - no elbow connectors - and every row is
// full-width inside it, so a hovered/active highlight starts right of the line.
// Labels truncate with an ellipsis (min-w-0 + truncate) instead of wrapping.
const ROW_BASE = "flex h-8 w-full min-w-0 items-center rounded-md px-2 text-sm transition-colors";

type OpenDoc = (event: MouseEvent<HTMLAnchorElement>, to: string) => void;

/** The open doc or file, and the folders that hold it. */
interface Active {
  id: string;
  folders: Set<string>;
}

/**
 * A doc's link. A plain anchor, not react-router's NavLink: that one redraws on
 * every location change, which on a large site means thousands of rows per page
 * move. `onOpen` does the client-side navigation.
 */
const DocLink = memo(function DocLink({ doc, to, active, nested = false, onOpen }: {
  doc: NavDoc;
  to: string;
  active: boolean;
  nested?: boolean;
  onOpen: OpenDoc;
}) {
  const label = doc.display_title ?? doc.title;
  const Icon = doc.is_home === 1 ? House : FileText;
  return (
    <a
      href={to}
      onClick={e => onOpen(e, to)}
      title={nested ? label : undefined}
      aria-current={active ? "page" : undefined}
      className={`${nested ? ROW_BASE : "flex h-8 items-center rounded-md px-2 text-sm transition-colors"} gap-2 hover:bg-accent hover:text-accent-foreground ${
        active ? "bg-accent text-accent-foreground font-medium" : "text-foreground/80"
      }`}
    >
      {/* Spacer reserves the folder chevron column (w-2.5 + gap-2 = the
          folder row's w-3 chevron + gap-1.5), so leaf icons line up
          under folder icons - the app sidebar's rule. */}
      {nested && <span aria-hidden className="w-2.5 shrink-0" />}
      <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <span className={nested ? "min-w-0 truncate" : "truncate"}>{label}</span>
    </a>
  );
});

const FileRow = memo(function FileRow({ file, active, onOpen }: { file: NavFile; active: boolean; onOpen: (file: NavFile) => void }) {
  return (
    <button
      onClick={() => onOpen(file)}
      title={file.name}
      className={`${ROW_BASE} gap-2 hover:bg-accent hover:text-accent-foreground ${
        active ? "bg-accent text-accent-foreground font-medium" : "text-foreground/80"
      }`}
    >
      <span aria-hidden className="w-2.5 shrink-0" />
      <FileTypeIcon mimeType={file.mime_type} name={file.name} className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate">{file.name}</span>
    </button>
  );
});

interface TreeProps {
  index: NavIndex;
  href: (docId: string) => string;
  /** null when the open page isn't in this part of the tree. */
  active: Active | null;
  onOpenDoc: OpenDoc;
  onOpenFile: (file: NavFile) => void;
}

const FolderNode = memo(function FolderNode({ folder, ...tree }: TreeProps & { folder: NavFolder }) {
  const [open, setOpen] = useState(true);
  const childrenId = `folder-children-${folder.id}`;

  return (
    // Contained, so the browser can pass over a folder when something changes
    // outside it. The margin leaves room for the rows' focus rings.
    <div className="min-w-0 [contain:layout_paint] [overflow-clip-margin:3px]">
      <button
        onClick={() => setOpen(v => !v)}
        aria-expanded={open}
        aria-controls={childrenId}
        title={folder.name}
        className={`${ROW_BASE} gap-1.5 text-muted-foreground hover:bg-accent hover:text-foreground`}
      >
        <ChevronRight className={`h-3 w-3 shrink-0 transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
        <Folder className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 truncate font-medium">{folder.name}</span>
      </button>
      {open && (
        <div id={childrenId} className="ml-3 flex flex-col gap-px border-l border-border pl-1">
          <NavLevel {...tree} parentId={folder.id} />
        </div>
      )}
    </div>
  );
});

function NavLevel({ parentId, ...tree }: TreeProps & { parentId: string | null }) {
  const { index, href, active, onOpenDoc, onOpenFile } = tree;
  return (
    <>
      {index.visibleFolders.get(parentId)?.map(folder => (
        <FolderNode key={folder.id} {...tree} folder={folder} active={active?.folders.has(folder.id) ? active : null} />
      ))}
      {index.docs.get(parentId)?.map(doc => (
        <DocLink key={doc.id} doc={doc} to={href(doc.id)} active={doc.id === active?.id} nested onOpen={onOpenDoc} />
      ))}
      {index.files.get(parentId)?.map(file => (
        <FileRow key={file.id} file={file} active={file.id === active?.id} onOpen={onOpenFile} />
      ))}
    </>
  );
}

export const PublicNav = memo(function PublicNav({
  index,
  homeDoc,
  matches,
  href,
  activeId,
  activeFolders,
  onOpenDoc,
  onOpenFile,
}: {
  /** Everything but the home doc, which is pinned above the tree. */
  index: NavIndex;
  homeDoc: NavDoc | null;
  /** Docs matching the title filter; null while it's empty. */
  matches: NavDoc[] | null;
  href: (docId: string) => string;
  activeId: string | null;
  /** The folders above the open page. */
  activeFolders: NavFolder[];
  onOpenDoc: OpenDoc;
  onOpenFile: (file: NavFile) => void;
}) {
  const active = useMemo(
    () => (activeId ? { id: activeId, folders: new Set(activeFolders.map(f => f.id)) } : null),
    [activeId, activeFolders],
  );
  if (matches) {
    if (matches.length === 0) return <p className="px-2 py-4 text-center text-xs text-muted-foreground">No results</p>;
    return matches.map(doc => <DocLink key={doc.id} doc={doc} to={href(doc.id)} active={doc.id === activeId} onOpen={onOpenDoc} />);
  }
  return (
    <>
      {homeDoc && <DocLink doc={homeDoc} to={href(homeDoc.id)} active={homeDoc.id === activeId} onOpen={onOpenDoc} />}
      <NavLevel index={index} href={href} active={active} parentId={null} onOpenDoc={onOpenDoc} onOpenFile={onOpenFile} />
    </>
  );
});
