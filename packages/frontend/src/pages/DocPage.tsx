import { useState, useEffect, useRef, useMemo, useDeferredValue, memo, isValidElement, lazy, Suspense, type ReactNode } from "react";
import { useParams, useLocation, useNavigate, useOutletContext, Link as RouterLink } from "react-router-dom";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import remarkFrontmatter from "remark-frontmatter";
import { remarkCallouts } from "@/lib/remark-callouts";
import { remarkImageAttrs } from "@/lib/remark-image-attrs";
import { remarkUnderline } from "@/lib/remark-underline";
import { remarkWikilinks, wikilinkUrlTransform } from "@/lib/remark-wikilinks";
import { makeDocLink } from "@/components/DocLink";
import { notifySiteTreeChanged } from "@/components/SidebarPageTree";
import { parseFrontmatter, setFrontmatterKey } from "@/lib/frontmatter";
import { toHeadingId } from "@/lib/headingSlug";
import { useScrollToHeading } from "@/hooks/useScrollToHeading";
import { Callout, type CalloutType } from "@/components/Callout";
import { MarkdownCode, PrintCodeBlock } from "@/components/CodeBlock";
import { AuthenticatedImage, seedUploadedImage } from "@/components/AuthenticatedImage";
import { DocCoverImage } from "@/components/DocCoverImage";
import { AudioEmbed } from "@/components/AudioEmbed";
import { looksLikeAudio, parseAudioSize, type AudioSize } from "@/lib/audioUrl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import { WysiwygEditor } from "@/components/wysiwyg/WysiwygEditor";
import { EditorPresence } from "@/components/EditorPresence";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { HistorySheet, type RevisionMeta } from "@/components/HistorySheet";
import { HistoryBanner } from "@/components/HistoryBanner";
import { UserAvatar } from "@/components/UserAvatar";
import { UserProfileCard } from "@/components/UserProfileCard";
import { MoreHorizontal, Pencil, X, Check, Save, Settings, Globe, Lock, Link, History, ChevronLeft, ChevronRight, Sparkles, Users, UserPlus, Trash2, HelpCircle, Code2, AlertCircle, FileDown, FileAudio, ImagePlus, ListTree, FolderInput, Folder, House, Tag, FileQuestion } from "lucide-react";
import { ExportPdfDialog } from "@/components/ExportPdfDialog";
import type { DocsLayoutContext, BreadcrumbItem } from "@/layouts/DocsLayout";
import { apiFetchJson } from "@/lib/apiFetch";
import { folderPathLabel, type MoveFolderLike } from "@/lib/fileManager";
import { restoreTrashEntry } from "@/lib/trash";
import { pushRecentItem } from "@/lib/recentDocs";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import { Kbd } from "@/components/ui/kbd";
import { createPortal } from "react-dom";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useActiveHeading } from "@/hooks/useActiveHeading";
import { DocOutline, outlineHeadings } from "@/components/DocOutline";
import { useToast } from "@/hooks/use-toast";
import { toast as sonnerToast } from "sonner";

// @codemirror/merge is only needed while comparing revisions - keep it out of
// the main bundle (same pattern as ExcalidrawCanvas).
const RevisionDiff = lazy(() => import("@/components/RevisionDiff"));

const PASTED_IMAGE_EXT: Record<string, string> = {
  "image/jpeg": "jpg", "image/jpg": "jpg", "image/svg+xml": "svg",
};

function formatPastedFilename(blob: { type: string }): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const ext = PASTED_IMAGE_EXT[blob.type]
    ?? blob.type.split("/")[1]?.replace(/\+.*$/, "")
    ?? "bin";
  return `pasted-${stamp}.${ext}`;
}

function childrenToText(children: React.ReactNode): string {
  if (typeof children === "string") return children;
  if (typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(childrenToText).join("");
  if (isValidElement(children)) return childrenToText((children.props as { children?: React.ReactNode }).children);
  return "";
}

function makeHeading(Tag: "h1" | "h2" | "h3" | "h4" | "h5" | "h6") {
  return function HeadingWithId({ children, node: _node, ...props }: React.ComponentPropsWithoutRef<"h1"> & { node?: unknown }) {
    const id = toHeadingId(childrenToText(children));
    return <Tag id={id} {...props}>{children}</Tag>;
  };
}

interface Heading { level: number; text: string; id: string }

function extractHeadings(content: string): Heading[] {
  const headings: Heading[] = [];
  const lines = content.split("\n");
  let inFrontmatter = false;
  let frontmatterDone = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && line.trimEnd() === "---") { inFrontmatter = true; continue; }
    if (inFrontmatter && !frontmatterDone) {
      if (line.trimEnd() === "---") { inFrontmatter = false; frontmatterDone = true; }
      continue;
    }
    const match = line.match(/^(#{1,6})\s+(.+)$/);
    if (match) {
      const text = match[2].trim();
      headings.push({ level: match[1].length, text, id: toHeadingId(text) });
    }
  }
  return headings;
}

// Outline entries for a doc: its headings minus a leading H1 that just repeats
// the page title (see outlineHeadings).
function docOutlineHeadings(doc: { title: string; content: string }): Heading[] {
  return outlineHeadings(extractHeadings(doc.content), parseFrontmatter(doc.content).title ?? doc.title);
}

// Says why the doc's own folder is greyed out in the Move picker.
function CurrentFolderMark() {
  return <span className="ml-auto shrink-0 pl-2 text-xs text-muted-foreground">Current</span>;
}

// Loading / not-found frame: the same padding, 44rem column and xl outline
// rail as the reading view, so these states sit exactly where the doc will.
function DocStateShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-full">
      <div className="min-w-0 flex-1 px-4 pb-24 pt-6 sm:px-6 sm:pt-10">
        <div className="mx-auto max-w-[44rem]">{children}</div>
      </div>
      <aside className="hidden w-60 shrink-0 xl:block" aria-hidden="true" />
    </div>
  );
}

function calcReadingTime(text: string): string {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const mins = Math.max(1, Math.round(words / 200));
  return `${mins} min read`;
}

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
}


function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground/80">{title}</p>
      {children}
    </div>
  );
}

// One table style for every reference group: the syntax (mono) on the left,
// a short label or the rendered result on the right, and an optional
// shortcut chip. Rows share the list's columns via subgrid, so the syntax
// column is as wide as its longest entry (at least 9.5rem, which keeps short
// groups like Headings and Emphasis aligned with each other) while always
// leaving the right column room; long syntax wraps instead of clipping.
type RefRow = { code: string; result: React.ReactNode; shortcut?: string };

// Long syntax (links, sized images…) won't fit beside a label in the docked
// panel without breaking mid-token, so those rows stack: syntax on its own
// line, label underneath.
const REF_STACK_AT = 22;

function RefTable({ rows, align = "center" }: { rows: RefRow[]; align?: "center" | "baseline" }) {
  // One fixed column template for every table in the sheet (syntax | result |
  // shortcut), so the result column starts at the same x in every section.
  return (
    <ul className="grid grid-cols-[minmax(0,1fr)_8rem_3.5rem] gap-x-3 divide-y divide-border overflow-hidden rounded-md border border-border bg-card">
      {rows.map(({ code, result, shortcut }) => {
        const label = typeof result === "string"
          ? <span className="text-[13px] leading-5 text-muted-foreground">{result}</span>
          : <span className="text-sm text-foreground">{result}</span>;
        if (code.length > REF_STACK_AT && !shortcut) {
          return (
            <li key={code} className="col-span-full flex flex-col gap-0.5 px-3 py-2">
              <code className="whitespace-pre-wrap font-mono text-xs text-foreground/90 [overflow-wrap:anywhere]">{code}</code>
              {label}
            </li>
          );
        }
        return (
          <li key={code} className={cn("col-span-full grid grid-cols-subgrid px-3 py-2", align === "baseline" ? "items-baseline" : "items-center")}>
            <code className="whitespace-pre-wrap font-mono text-xs text-foreground/90 [overflow-wrap:anywhere]">{code}</code>
            {label}
            {shortcut ? <Kbd className="shrink-0 justify-self-end">{shortcut}</Kbd> : <span aria-hidden="true" />}
          </li>
        );
      })}
    </ul>
  );
}

// Plain [syntax, label] pairs - the common case.
function RefList({ items }: { items: [string, string][] }) {
  return <RefTable rows={items.map(([code, result]) => ({ code, result }))} />;
}

// Headings: show each level at its real relative size next to its syntax.
function HeadingSamples() {
  const rows: RefRow[] = ([["#", "Heading 1", "text-xl"], ["##", "Heading 2", "text-lg"], ["###", "Heading 3", "text-base"]] as const)
    .map(([code, label, size]) => ({ code, result: <span className={cn("font-semibold tracking-tight", size)}>{label}</span> }));
  return <RefTable rows={rows} align="baseline" />;
}

// Emphasis: syntax → rendered result → shortcut, in aligned columns.
function EmphasisSamples() {
  return (
    <RefTable rows={[
      { code: "**bold**", result: <strong className="font-semibold">bold</strong>, shortcut: "Ctrl+B" },
      { code: "*italic*", result: <em>italic</em>, shortcut: "Ctrl+I" },
      { code: "__underline__", result: <u className="underline-offset-2">underline</u>, shortcut: "Ctrl+U" },
      { code: "~~strikethrough~~", result: <s>strikethrough</s> },
    ]} />
  );
}

// Square icon tool in the reading-mode action row: 40px inline on phones,
// 32px in the desktop top bar (max-sm: overrides the Button's touch bump).
const TOOL_ICON_BUTTON = "h-11 w-11 max-sm:h-11 max-sm:w-11 md:h-8 md:w-8 text-muted-foreground hover:text-foreground";

function MajorSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-4">
      <h3 className="text-base font-semibold">{title}</h3>
      {children}
    </div>
  );
}

function Code({ children }: { children: string }) {
  return (
    <pre className="rounded-md border border-border bg-card px-3 py-2 font-mono text-xs font-normal leading-relaxed text-foreground/90 overflow-x-auto whitespace-pre">{children}</pre>
  );
}

const remarkPlugins = [remarkFrontmatter, remarkWikilinks, remarkGfm, remarkBreaks, remarkCallouts, remarkImageAttrs, remarkUnderline];

function makeAuthenticatedImage(projectId: string) {
  return function AuthImg(props: React.ComponentPropsWithoutRef<"img"> & { node?: { properties?: Record<string, unknown> }; "data-size"?: string }) {
    const src = typeof props.src === "string" ? props.src : "";
    const alt = typeof props.alt === "string" ? props.alt : undefined;
    if (looksLikeAudio(src, alt)) {
      // remark-image-attrs stamps data-size onto hProperties; react-markdown
      // surfaces it both as a direct prop and via node.properties depending on
      // version, so check both for resilience.
      const rawSize = props["data-size"] ?? (props.node?.properties?.["dataSize"] as string | undefined);
      return <AudioEmbed src={src} alt={alt} size={parseAudioSize(rawSize)} projectId={projectId} />;
    }
    return <AuthenticatedImage {...props} projectId={projectId} />;
  };
}

const WAVEFORM_FULL = [
  0.22, 0.41, 0.68, 0.58, 0.88, 0.83, 0.51, 0.34, 0.61, 0.79,
  0.73, 0.49, 0.62, 0.84, 0.69, 0.38, 0.52, 0.74, 0.63, 0.28,
  0.21, 0.36, 0.64, 0.54, 0.91, 0.81, 0.44, 0.31, 0.56, 0.76,
  0.71, 0.46, 0.57, 0.82, 0.66, 0.33, 0.47, 0.72, 0.61, 0.24,
];
const WAVEFORM_SMALL = [0.29, 0.54, 0.78, 0.65, 0.92, 0.81, 0.54, 0.38, 0.63, 0.85, 0.72, 0.47, 0.58, 0.81, 0.67, 0.36, 0.51, 0.74, 0.61, 0.31];

function AudioPdfPlaceholder({ alt, size = "full" }: { alt?: string; size?: AudioSize }) {
  if (size === "small") {
    const svgH = 16;
    return (
      <span className="cm-wysiwyg-audio cm-wysiwyg-audio--small inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2 py-[3px] align-middle text-muted-foreground">
        <svg width={WAVEFORM_SMALL.length * 2.5 - 0.5} height={svgH} aria-hidden="true" style={{ flexShrink: 0 }}>
          {WAVEFORM_SMALL.map((r, i) => {
            const h = Math.round(r * svgH);
            return <rect key={i} x={i * 2.5} y={(svgH - h) / 2} width="2" height={h} rx="1" fill="currentColor" />;
          })}
        </svg>
        {alt && <span className="max-w-[13ch] truncate text-[10px] text-muted-foreground">{alt}</span>}
      </span>
    );
  }
  return (
    <div className="cm-wysiwyg-audio cm-wysiwyg-audio--full rounded-lg border border-border bg-muted/30 p-4">
      <div className="mb-3 flex h-20 items-end justify-center gap-[3px] overflow-hidden" aria-hidden="true">
        {WAVEFORM_FULL.map((r, i) => (
          <div key={i} className="flex-1 rounded-sm bg-primary/25" style={{ height: `${Math.round(r * 64)}px` }} />
        ))}
      </div>
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <FileAudio className="h-4 w-4 shrink-0" />
        {alt ? <span className="truncate">{alt}</span> : <span className="italic">Audio file</span>}
      </div>
    </div>
  );
}

function makeAuthenticatedImageForPdf(projectId: string) {
  return function AuthImgPdf(props: React.ComponentPropsWithoutRef<"img"> & { node?: { properties?: Record<string, unknown> }; "data-size"?: string }) {
    const src = typeof props.src === "string" ? props.src : "";
    const alt = typeof props.alt === "string" ? props.alt : undefined;
    if (looksLikeAudio(src, alt)) {
      const rawSize = props["data-size"] ?? (props.node?.properties?.["dataSize"] as string | undefined);
      return <AudioPdfPlaceholder alt={alt} size={parseAudioSize(rawSize)} />;
    }
    return <AuthenticatedImage {...props} projectId={projectId} fallback={<span data-print-state="pending" />} />;
  };
}

const baseMarkdownComponents = {
  blockquote({ children, node, ...props }: React.ComponentPropsWithoutRef<"blockquote"> & { node?: { properties?: Record<string, unknown> } }) {
    const p = node?.properties;
    const calloutType = p?.["data-callout"] as CalloutType | undefined;
    if (calloutType) {
      return (
        <Callout
          type={calloutType}
          title={p?.["data-callout-title"] as string | undefined}
          fold={p?.["data-callout-fold"] as string | undefined}
        >
          {children}
        </Callout>
      );
    }
    return <blockquote {...props}>{children}</blockquote>;
  },
  h1: makeHeading("h1"),
  h2: makeHeading("h2"),
  h3: makeHeading("h3"),
  h4: makeHeading("h4"),
  h5: makeHeading("h5"),
  h6: makeHeading("h6"),
  code: MarkdownCode,
};

// The whole document as static HTML, for Export PDF. CodeMirror's reading view
// only renders the lines on screen, so the print engine can't paginate it; this
// sibling is hidden on screen and shown in the clone that gets printed.
// Rendering it costs as much as a second copy of the page and loads every
// image, so it is only mounted for an export. Deferred, so the dialog paints
// first; memoised, so it isn't parsed again when the page re-renders.
const PrintCopy = memo(function PrintCopy({ content, components }: { content: string; components: Components }) {
  const render = useDeferredValue(true, false);
  return (
    <div className="pdf-print-mirror" data-print-state={render ? undefined : "building"}>
      {render && (
        <ReactMarkdown remarkPlugins={remarkPlugins} components={components} urlTransform={wikilinkUrlTransform}>
          {content}
        </ReactMarkdown>
      )}
    </div>
  );
});

interface Doc {
  id: string;
  title: string;
  content: string;
  folder_id: string | null;
  updated_at: string;
  published_at: string | null;
  show_heading: number;
  show_last_updated: number;
  display_title?: string | null;
  hide_title?: boolean | null;
  myRole?: string;
  myPermission?: string | null;
  ai_summary?: string | null;
  ai_summary_version?: string | null;
  tags?: string | null;
}

type SharePermission = "view" | "edit";

interface DocShareMember {
  userId: string;
  name: string;
  email: string;
  permission: SharePermission;
}

interface ShareableMember {
  userId: string;
  name: string;
  email: string;
  role: string;
}

interface RevisionDetail extends RevisionMeta {
  content: string;
}

const REVISIONS_PAGE_SIZE = 50;

// One page per document. The route keeps this component mounted between
// documents, so without the key a document that fails to load (or answers
// late) would leave the previous one on screen, and Save would then write that
// one's text over the document in the address bar.
export function DocPage() {
  const { docId } = useParams<{ docId: string }>();
  return <DocPageContent key={docId ?? "new"} />;
}

function DocPageContent() {
  const { projectId, docId } = useParams<{ projectId: string; docId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const { updateDocTitle, addDoc, setBreadcrumbs, headerActionSlot, projectName, projectPublishedAt, changelogMode, docs: allDocs, folders: allFolders, docsLoaded, foldersLoaded, aiEnabled, aiSummarizationType, projectFeatures, currentUser } = useOutletContext<DocsLayoutContext>();
  // Mounted at /docs/new (no :docId param): the document doesn't exist server-side
  // yet - the editor opens on a synthesized empty doc and the first save POSTs it.
  const isNewDoc = !docId;
  const REALTIME = 4;
  const realtimeEnabled = !!(projectFeatures & REALTIME);
  const { toast } = useToast();

  const markdownComponents = useMemo(() => ({
    ...baseMarkdownComponents,
    img: makeAuthenticatedImage(projectId ?? ""),
    a: makeDocLink({
      docs: allDocs,
      folders: allFolders,
      docsLoaded,
      foldersLoaded,
      buildUrl: (docId, anchor) =>
        `/projects/${projectId}/docs/${docId}${anchor ? "#" + anchor : ""}`,
    }),
  }), [projectId, allDocs, allFolders, docsLoaded, foldersLoaded]);

  const pdfMarkdownComponents = useMemo(() => ({
    ...baseMarkdownComponents,
    pre: PrintCodeBlock,
    img: makeAuthenticatedImageForPdf(projectId ?? ""),
    a: makeDocLink({
      docs: allDocs,
      folders: allFolders,
      docsLoaded,
      foldersLoaded,
      buildUrl: (docId, anchor) =>
        `/projects/${projectId}/docs/${docId}${anchor ? "#" + anchor : ""}`,
    }),
  }), [projectId, allDocs, allFolders, docsLoaded, foldersLoaded]);

  const showInkCritSparkles = currentUser?.personalPlan === "ink" && currentUser.personalCritSparkles;
  const wysiwygCtx = useMemo(() => ({
    projectId,
    isPublic: false,
    currentDocId: docId,
    revealOnCursor: true,
    showInkCritSparkles,
    docs: allDocs,
    folders: allFolders,
    docsLoaded,
    foldersLoaded,
    buildUrl: (id: string, anchor?: string) =>
      `/projects/${projectId}/docs/${id}${anchor ? "#" + anchor : ""}`,
  }), [projectId, docId, showInkCritSparkles, allDocs, allFolders, docsLoaded, foldersLoaded]);

  const [doc, setDoc] = useState<Doc | null>(null);
  const [myRole, setMyRole] = useState<string | null>(null);
  const [myPermission, setMyPermission] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);
  const [editing, setEditing] = useState(false);
  const [outlineSheetOpen, setOutlineSheetOpen] = useState(false);
  const [isDesktop, setIsDesktop] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.("(min-width: 768px)").matches);
  useEffect(() => {
    const mq = window.matchMedia?.("(min-width: 768px)");
    if (!mq) return;
    const onChange = () => setIsDesktop(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  const [exportOpen, setExportOpen] = useState(false);
  // The content being printed. Its print copy stays mounted until the browser is
  // done, because the clone being printed shares the copy's image blobs.
  const [exportedContent, setExportedContent] = useState<string | null>(null);
  useEffect(() => {
    const done = () => setExportedContent(null);
    window.addEventListener("afterprint", done);
    return () => window.removeEventListener("afterprint", done);
  }, []);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveFolders, setMoveFolders] = useState<MoveFolderLike[] | null>(null);
  const [moving, setMoving] = useState(false);
  const [trashConfirmOpen, setTrashConfirmOpen] = useState(false);
  const [trashing, setTrashing] = useState(false);
  const [docSettingsOpen, setDocSettingsOpen] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [togglingPublish, setTogglingPublish] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [revisions, setRevisions] = useState<RevisionMeta[] | null>(null);
  const [revisionsHasMore, setRevisionsHasMore] = useState(false);
  const [loadingMoreRevisions, setLoadingMoreRevisions] = useState(false);
  const [viewingRevision, setViewingRevision] = useState<RevisionDetail | null>(null);
  const [loadingRevision, setLoadingRevision] = useState(false);
  // Changes when the user leaves the document, so a late history or revision
  // reply for it can be ignored.
  const docVisitRef = useRef(0);
  useEffect(() => () => { docVisitRef.current++; setLoadingRevision(false); }, [docId]);
  const [reverting, setReverting] = useState(false);
  // "Changes" view while a historical revision is open: diff the viewed
  // revision against the live document, or against the previous revision.
  const [revisionView, setRevisionView] = useState<"rendered" | "diff">("rendered");
  const [diffBase, setDiffBase] = useState<"current" | "previous">("current");
  const [prevRevisionContent, setPrevRevisionContent] = useState<string | null>(null);
  const [changelogDialogOpen, setChangelogDialogOpen] = useState(false);
  const [changelogText, setChangelogText] = useState("");
  const [aiSummaryLoading, setAiSummaryLoading] = useState(false);
  const [markdownHelpOpen, setMarkdownHelpOpen] = useState(false);
  // On desktop the Markdown reference docks beside the page instead of over
  // it: flag the root so the app's main column gives up the panel's width.
  useEffect(() => {
    if (!(markdownHelpOpen && isDesktop)) return;
    const root = document.documentElement;
    root.dataset.sidePanel = "open";
    return () => { delete root.dataset.sidePanel; };
  }, [markdownHelpOpen, isDesktop]);
  const [rawMode, setRawMode] = useState(false);
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [docShares, setDocShares] = useState<DocShareMember[]>([]);
  const [sharesLoading, setSharesLoading] = useState(false);
  const [shareableMembers, setShareableMembers] = useState<ShareableMember[]>([]);
  const [addingShareUserId, setAddingShareUserId] = useState<string | null>(null);
  const [removingShareUserId, setRemovingShareUserId] = useState<string | null>(null);
  const [updatingShareUserId, setUpdatingShareUserId] = useState<string | null>(null);
  const [folderShareLoading, setFolderShareLoading] = useState(false);
  const [pendingAddPermission, setPendingAddPermission] = useState<Record<string, SharePermission>>({});

  const [remoteEditors, setRemoteEditors] = useState<{ userId: string; name: string; color: string; personalPlan?: "free" | "ink"; personalPlanStyle?: string | null }[]>([]);

  // Realtime collab fatal state - set when the server rejects further sync because the
  // doc has exceeded the size cap. The editor remounts in non-collab mode while this is true.
  const [collabFatal, setCollabFatal] = useState(false);
  const [collabFatalReason, setCollabFatalReason] = useState<string | null>(null);
  // Names this page's editor to the realtime room, so the room can tell a Save
  // pressed here from one made without it.
  const [editorSession] = useState(() => crypto.randomUUID());
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [resettingCollab, setResettingCollab] = useState(false);
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);

  const assetsFolderPromiseRef = useRef<Map<string | null, Promise<string>>>(new Map());
  const coverInputRef = useRef<HTMLInputElement>(null);
  const [coverBusy, setCoverBusy] = useState(false);

  // Scroll-to-heading for the reading view's outline buttons and for URL
  // `#heading` anchors (e.g. links copied via the heading anchor button).
  // Resolves the heading's line in the markdown source and scrolls the
  // layout's scroll container - `getElementById` can't work here because
  // CodeMirror virtualises off-screen lines. Fed the *displayed* content so
  // it stays correct while previewing a historical revision.
  const scrollToHash = useScrollToHeading(viewingRevision ? viewingRevision.content : doc?.content);
  const activeHeadingId = useActiveHeading(
    editing ? undefined : doc?.content,
    doc ? docOutlineHeadings(doc).map(h => h.id) : [],
  );

  // Scroll to the URL-hash anchor once the doc is rendered. Keyed by
  // doc + hash so re-renders (saves, revision loads) don't re-yank the
  // scroll position while the hash lingers in the URL.
  const lastHashScrollRef = useRef<string | null>(null);
  useEffect(() => {
    if (!doc || loading || editing) return;
    const raw = location.hash.slice(1);
    if (!raw) { lastHashScrollRef.current = null; return; }
    const key = `${docId ?? ""}#${raw}`;
    if (lastHashScrollRef.current === key) return;
    lastHashScrollRef.current = key;
    let hash: string;
    try { hash = decodeURIComponent(raw); } catch { hash = raw; }
    scrollToHash(hash);
  }, [doc, loading, editing, docId, location.hash, scrollToHash]);

  async function handlePasteImage(file: File): Promise<{ url: string; alt: string }> {
    if (!projectId) throw new Error("no project");
    const parent: string | null = doc?.folder_id ?? null;

    let folderPromise = assetsFolderPromiseRef.current.get(parent);
    if (!folderPromise) {
      folderPromise = (async () => {
        const existing = allFolders.find(f => f.name === "doc_assets" && f.parent_id === parent);
        if (existing) return existing.id;
        const created = await apiFetchJson<{ id: string }>("/api/folders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "doc_assets", projectId, parentId: parent, type: "docs" }),
        });
        if (!created.ok || !created.data) throw new Error(created.error ?? "Could not create assets folder.");
        return created.data.id;
      })();
      // On failure, evict so the next paste retries the resolution.
      folderPromise.catch(() => assetsFolderPromiseRef.current.delete(parent));
      assetsFolderPromiseRef.current.set(parent, folderPromise);
    }

    const filename = formatPastedFilename(file);
    const toastId = sonnerToast.loading(`Uploading ${filename}…`);
    try {
      const folderId = await folderPromise;
      const named = new File([file], filename, { type: file.type });
      const form = new FormData();
      form.append("file", named);
      form.append("projectId", projectId);
      form.append("folderId", folderId);
      const upload = await apiFetchJson<{ id: string; mime_type: string }>("/api/files", { method: "POST", body: form });
      if (!upload.ok || !upload.data) throw new Error(upload.error ?? "Upload rejected.");
      const url = `/api/files/${upload.data.id}/content`;
      await seedUploadedImage(url, projectId, named, upload.data.mime_type);
      sonnerToast.success(`Uploaded ${filename}`, { id: toastId });
      return { url, alt: filename };
    } catch (err) {
      const message = err instanceof Error ? err.message : "Upload failed.";
      sonnerToast.error("Image upload failed", { id: toastId, description: message });
      throw err;
    }
  }

  useEffect(() => {
    if (!docId) {
      // New-document mode: synthesize an empty doc (folder target comes from the
      // creating view via location.state) and open the editor straight away.
      const folderId = (location.state?.folderId as string | null | undefined) ?? null;
      setDoc({ id: "", title: "Untitled", content: "", folder_id: folderId, updated_at: new Date().toISOString(), published_at: null, show_heading: 1, show_last_updated: 1 });
      setTitleDraft("");
      setDraft("");
      setSaveError(null);
      setEditing(true);
      setLoading(false);
      setCollabFatal(false);
      setCollabFatalReason(null);
      return () => setBreadcrumbs([]);
    }
    setLoading(true);
    setEditing(false);
    setCollabFatal(false);
    setCollabFatalReason(null);
    // Revision-history state is per-document - without these resets, navigating
    // to another doc would keep rendering the previous doc's revision (and diff
    // it against the new doc's live content).
    setHistoryOpen(false);
    setRevisions(null);
    setRevisionsHasMore(false);
    setViewingRevision(null);
    setRevisionView("rendered");
    setDiffBase("current");
    setPrevRevisionContent(null);
    setOffline(false);
    const visit = docVisitRef.current;
    apiFetchJson<Doc>(`/api/docs/${docId}`)
      .then(result => {
        if (visit === docVisitRef.current) setOffline(result.status === 0);
        if (result.ok && result.data) {
          setDoc(result.data);
          setMyRole(result.data.myRole ?? null);
          setMyPermission(result.data.myPermission ?? null);
          if (projectId) pushRecentItem(projectId, { id: result.data.id, title: result.data.title, kind: "doc" });
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
    return () => setBreadcrumbs([]);
  }, [docId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sets the breadcrumb folder path. Uses location.state.folderPath when the user
  // navigates from the project sidebar (which knows the path it came from); otherwise
  // - e.g. when a wikilink jumps here - derives the path from doc.folder_id walking
  // up through the folder tree.
  useEffect(() => {
    if (!doc || (docId ? doc.id !== docId : doc.id !== "")) return;
    const statePath = location.state?.folderPath as { id: string | null; name: string }[] | undefined;
    // Folder ancestry without the project crumb. FileManager prefixes it; wikilink jumps don't.
    let folderAncestry: { id: string | null; name: string }[];
    if (statePath) {
      folderAncestry = statePath.length > 0 && statePath[0].id === null ? statePath.slice(1) : statePath;
    } else {
      const built: { id: string | null; name: string }[] = [];
      let currentId: string | null = doc.folder_id ?? null;
      while (currentId) {
        const folder = allFolders.find(f => f.id === currentId);
        if (!folder) break;
        built.unshift({ id: folder.id, name: folder.name });
        currentId = folder.parent_id;
      }
      folderAncestry = built;
    }
    const projectCrumb: BreadcrumbItem = {
      id: null,
      name: projectName,
      onClick: () => navigate(`/projects/${projectId}`),
    };
    const folderCrumbs: BreadcrumbItem[] = folderAncestry.map(crumb => ({
      id: crumb.id,
      name: crumb.name,
      onClick: () => navigate(crumb.id ? `/projects/${projectId}/folders/${crumb.id}` : `/projects/${projectId}`),
    }));
    // While editing, the doc's own crumb is replaced by the editable title
    // field rendered into the top bar (see the editing branch below).
    setBreadcrumbs(editing
      ? [projectCrumb, ...folderCrumbs].map(c => ({ ...c, forceLink: true }))
      : [projectCrumb, ...folderCrumbs, { id: docId ?? "new", name: isNewDoc ? "New document" : doc.title }]);
  }, [doc, docId, isNewDoc, editing, allFolders, projectId, projectName, navigate, location.state, setBreadcrumbs]);

  function generateSummary() {
    if (!doc || aiSummaryLoading) return;
    setAiSummaryLoading(true);
    apiFetchJson<{ summary?: string }>("/api/ai/summarize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ docId: doc.id }),
    })
      .then(result => {
        if (result.ok && result.data?.summary) {
          const summary = result.data.summary;
          setDoc(prev => prev ? { ...prev, ai_summary: summary, ai_summary_version: prev.updated_at } : prev);
        }
      })
      .catch(() => {})
      .finally(() => setAiSummaryLoading(false));
  }

  useEffect(() => {
    if (!doc || !docId || !aiEnabled || viewingRevision) return;
    if (aiSummarizationType !== "automatic") return;
    // If cached summary is up-to-date, no need to re-fetch
    if (doc.ai_summary && doc.ai_summary_version === doc.updated_at) return;
    generateSummary();
  }, [doc?.id, aiEnabled, aiSummarizationType, viewingRevision]); // eslint-disable-line react-hooks/exhaustive-deps

  function startEditing() {
    if (!doc) return;
    setTitleDraft(doc.title);
    setDraft(doc.content);
    setSaveError(null);
    setEditing(true);
  }

  function cancelEditing() {
    if (isNewDoc) {
      // Nothing was created server-side - just leave. Prefer going back to
      // wherever the user came from; fall back to the project root when this
      // page is the first history entry (e.g. the URL was opened directly).
      if ((window.history.state?.idx ?? 0) > 0) navigate(-1);
      else navigate(`/projects/${projectId}`, { replace: true });
      return;
    }
    // A live session has already shared what was typed, so that is the document
    // now; there is nothing to go back to.
    if (collabLive) setDoc(prev => prev ? { ...prev, content: draft } : prev);
    setEditing(false);
    setSaveError(null);
    // Clear collab-fatal state so the next time the user opens the editor it tries collab fresh.
    setCollabFatal(false);
    setCollabFatalReason(null);
  }

  async function handleResetCollab() {
    if (!docId) return;
    setResettingCollab(true);
    try {
      const result = await apiFetchJson(`/api/docs/${docId}/collab/reset`, { method: "POST" });
      if (result.ok) {
        setCollabFatal(false);
        setCollabFatalReason(null);
        toast({ title: "Real-time sync restored." });
      } else {
        toast({ title: "Couldn't restore real-time sync.", variant: "destructive" });
      }
    } catch {
      toast({ title: "Couldn't restore real-time sync.", variant: "destructive" });
    } finally {
      setResettingCollab(false);
    }
  }

  async function handleSave(changelog?: string) {
    if (!doc) return;
    if (isNewDoc) {
      if (!projectId) return;
      setSaving(true);
      setSaveError(null);
      try {
        const title = titleDraft.trim() || "Untitled";
        const result = await apiFetchJson<{ id: string; folderId?: string | null }>("/api/docs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title, content: draft, projectId, folderId: doc.folder_id }),
        });
        if (result.ok && result.data) {
          addDoc({ id: result.data.id, title, folder_id: result.data.folderId ?? doc.folder_id });
          // Swap the /docs/new history entry for the real document, which
          // refetches through the normal load path (role, shares, etc.).
          navigate(`/projects/${projectId}/docs/${result.data.id}`, { replace: true, state: { folderPath: location.state?.folderPath } });
        } else {
          setSaveError(result.status === 0 ? "Could not connect to the server." : "Failed to save. Please try again.");
        }
      } catch {
        setSaveError("Could not connect to the server.");
      } finally {
        setSaving(false);
      }
      return;
    }
    if (!docId) return;
    setSaving(true);
    setSaveError(null);
    try {
      const body: Record<string, unknown> = { title: titleDraft, content: draft };
      if (changelog) body.changelog = changelog;
      if (collabLive) body.editorSession = editorSession;
      const result = await apiFetchJson<Doc>(`/api/docs/${docId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (result.ok && result.data) {
        const data = result.data;
        // Spread-merge so fields the PUT response doesn't echo (display_title,
        // hide_title, ai_summary, myRole, myPermission) survive the update.
        setDoc(prev => prev ? { ...prev, ...data } : data);
        updateDocTitle(docId, data.title);
        setEditing(false);
        // The server echoes `content` only when the body actually changed; a
        // no-op save records no revision, so a provided changelog went nowhere.
        if (changelog && !("content" in data)) {
          toast({ title: "No content changes – your changelog note wasn't saved." });
        }
      } else {
        setSaveError(result.status === 0 ? "Could not connect to the server." : "Failed to save. Please try again.");
      }
    } catch {
      setSaveError("Could not connect to the server.");
    } finally {
      setSaving(false);
    }
  }

  // Header image (frontmatter `cover:`). Uploads reuse the paste-image flow, then
  // upsert the cover into the live document content via a content-only PUT.
  async function saveCover(content: string) {
    if (!docId) return;
    const result = await apiFetchJson<Doc>(`/api/docs/${docId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    });
    if (result.ok && result.data) {
      const data = result.data;
      // Force the new content locally - settings-style PUTs may not echo it, and
      // the banner reads `doc.content`'s frontmatter to render.
      setDoc(prev => prev ? { ...prev, ...data, content } : prev);
    } else {
      toast({ title: "Could not update the header image.", variant: "destructive" });
    }
  }

  async function handleCoverFile(file: File) {
    if (!docId || !doc) return;
    setCoverBusy(true);
    try {
      const { url } = await handlePasteImage(file);
      await saveCover(setFrontmatterKey(doc.content, "cover", url));
    } catch {
      // handlePasteImage already surfaces upload failures via toast.
    } finally {
      setCoverBusy(false);
    }
  }

  async function handleRemoveCover() {
    if (!docId || !doc) return;
    setCoverBusy(true);
    try {
      await saveCover(setFrontmatterKey(doc.content, "cover", null));
    } finally {
      setCoverBusy(false);
    }
  }

  function handleSaveClick() {
    // A brand-new document has no "what changed" to record - skip the
    // changelog prompt even when the project enforces one.
    if (isNewDoc || changelogMode === "off") {
      handleSave();
    } else {
      setChangelogText("");
      setChangelogDialogOpen(true);
    }
  }

  async function handleTogglePublish() {
    if (!docId || !doc) return;
    setTogglingPublish(true);
    const publishedAt = doc.published_at ? null : new Date().toISOString();
    try {
      const result = await apiFetchJson<Doc>(`/api/docs/${docId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publishedAt }),
      });
      if (result.ok && result.data) {
        const data = result.data;
        // Spread-merge - settings PUTs no longer echo content, so replacing
        // would clobber it.
        setDoc(prev => prev ? { ...prev, ...data } : data);
        toast({ title: data.published_at ? "Document published." : "Document unpublished." });
      } else if (!result.redirected) {
        toast({ title: "Could not update publish state.", description: result.error, variant: "destructive" });
      }
    } catch {
      toast({ title: "Could not update publish state.", variant: "destructive" });
    } finally {
      setTogglingPublish(false);
    }
  }

  async function handleToggleLastUpdated(show: boolean) {
    if (!docId || !doc) return;
    try {
      const result = await apiFetchJson<Doc>(`/api/docs/${docId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ showLastUpdated: show }),
      });
      if (result.ok && result.data) {
        const data = result.data;
        setDoc(prev => prev ? { ...prev, ...data } : data);
      }
    } catch {
      // fail silently
    }
  }

  async function handleToggleHeading(show: boolean) {
    if (!docId || !doc) return;
    try {
      const result = await apiFetchJson<Doc>(`/api/docs/${docId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ showHeading: show }),
      });
      if (result.ok && result.data) {
        const data = result.data;
        setDoc(prev => prev ? { ...prev, ...data } : data);
      }
    } catch {
      // fail silently
    }
  }

  // Move picker rows: every folder with its full ancestry label, sorted by
  // path - same rows as the File Manager's and the file viewer's pickers.
  const moveDestinations = useMemo(() => {
    const all = moveFolders ?? [];
    const byId = new Map(all.map(f => [f.id, f]));
    return all
      .map(f => ({ folder: f, label: folderPathLabel(all, f, byId) }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: "base" }));
  }, [moveFolders]);

  function copyDocLink() {
    navigator.clipboard.writeText(`${window.location.origin}/projects/${projectId}/docs/${docId}`);
    toast({ title: "Link copied" });
  }

  async function openMove() {
    setMoveOpen(true);
    setMoveFolders(null);
    const result = await apiFetchJson<MoveFolderLike[]>(`/api/folders?projectId=${projectId}&all=1`);
    if (result.ok && result.data) setMoveFolders(result.data);
    else {
      setMoveFolders([]);
      if (!result.redirected) toast({ title: "Couldn't load folders.", description: result.error, variant: "destructive" });
    }
  }

  async function handleMoveTo(targetFolderId: string | null) {
    if (!docId || !doc || moving) return;
    setMoving(true);
    try {
      const result = await apiFetchJson(`/api/docs/${docId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folderId: targetFolderId }),
      });
      if (result.ok) {
        setDoc(prev => (prev && prev.id === docId ? { ...prev, folder_id: targetFolderId } : prev));
        // The address stays the same, so the sidebar won't refetch by itself.
        notifySiteTreeChanged();
        // Rebuild the breadcrumb trail for the new location - router state
        // still describes the old folder.
        const byId = new Map((moveFolders ?? []).map(f => [f.id, f]));
        const chain: { id: string; name: string }[] = [];
        const seen = new Set<string>();
        for (let id = targetFolderId; id && !seen.has(id); id = byId.get(id)?.parent_id ?? null) {
          seen.add(id);
          const folder = byId.get(id);
          if (!folder) break;
          chain.unshift({ id: folder.id, name: folder.name });
        }
        navigate(location.pathname + location.hash, {
          replace: true,
          state: { ...(location.state ?? {}), folderPath: [{ id: null, name: projectName }, ...chain] },
        });
        setMoveOpen(false);
        const dest = chain.at(-1);
        toast({ title: dest ? `Moved to "${dest.name}".` : "Moved to the top level." });
      } else if (!result.redirected) {
        toast({ title: "Failed to move document.", description: result.error, variant: "destructive" });
      }
    } finally {
      setMoving(false);
    }
  }

  async function handleMoveToTrash() {
    if (!docId || !doc || !projectId || trashing) return;
    setTrashing(true);
    const { id, title, folder_id } = doc;
    try {
      const result = await apiFetchJson<{ trashEntryId?: string }>(`/api/docs/${id}`, { method: "DELETE" });
      if (result.ok) {
        const entryId = result.data?.trashEntryId;
        setTrashConfirmOpen(false);
        navigate(folder_id ? `/projects/${projectId}/folders/${folder_id}` : `/projects/${projectId}`);
        toast({
          title: `Moved "${title}" to the recycle bin.`,
          action: entryId ? {
            label: "Undo",
            onClick: () => {
              void restoreTrashEntry(projectId, entryId).then(r => {
                if (r.ok) navigate(`/projects/${projectId}/docs/${id}`);
                else if (!r.redirected) toast({ title: `Couldn't restore "${title}".`, description: r.error, variant: "destructive" });
              });
            },
          } : undefined,
        });
      } else if (!result.redirected) {
        toast({ title: "Couldn't move the document to the recycle bin.", description: result.error, variant: "destructive" });
        setTrashConfirmOpen(false);
      }
    } finally {
      setTrashing(false);
    }
  }

  async function openHistory() {
    const visit = docVisitRef.current;
    setHistoryOpen(true);
    setRevisions(null);
    setRevisionsHasMore(false);
    const result = await apiFetchJson<RevisionMeta[]>(`/api/docs/${docId}/revisions?limit=${REVISIONS_PAGE_SIZE}`);
    if (visit !== docVisitRef.current) return;
    if (result.ok) {
      const rows = result.data ?? [];
      setRevisions(rows);
      setRevisionsHasMore(rows.length === REVISIONS_PAGE_SIZE);
    } else if (!result.redirected) {
      setHistoryOpen(false);
      toast({ title: "Couldn't load the history.", description: result.error, variant: "destructive" });
    }
  }

  async function loadMoreRevisions() {
    if (!revisions || revisions.length === 0 || loadingMoreRevisions) return;
    const last = revisions[revisions.length - 1];
    setLoadingMoreRevisions(true);
    try {
      const params = new URLSearchParams({
        limit: String(REVISIONS_PAGE_SIZE),
        before: last.created_at,
        beforeId: last.id,
      });
      const result = await apiFetchJson<RevisionMeta[]>(`/api/docs/${docId}/revisions?${params}`);
      if (result.ok) {
        const rows = result.data ?? [];
        setRevisions(prev => prev ? [...prev, ...rows] : rows);
        setRevisionsHasMore(rows.length === REVISIONS_PAGE_SIZE);
      }
    } finally {
      setLoadingMoreRevisions(false);
    }
  }

  async function viewRevision(revisionId: string) {
    const visit = docVisitRef.current;
    setLoadingRevision(true);
    const result = await apiFetchJson<RevisionDetail>(`/api/docs/${docId}/revisions/${revisionId}`);
    if (visit !== docVisitRef.current) return;
    if (result.ok && result.data) setViewingRevision(result.data);
    else if (!result.redirected) toast({ title: "Couldn't open that version.", description: result.error, variant: "destructive" });
    setLoadingRevision(false);
  }

  // Reset the changes view whenever the viewed revision changes.
  useEffect(() => {
    setRevisionView("rendered");
    setDiffBase("current");
    setPrevRevisionContent(null);
  }, [viewingRevision?.id]);

  // The revision immediately older than the one being viewed (list is ordered
  // created_at DESC). Null when viewing the oldest loaded revision.
  const prevRevisionMeta = useMemo(() => {
    if (!viewingRevision || !revisions) return null;
    const idx = revisions.findIndex(r => r.id === viewingRevision.id);
    return idx >= 0 && idx + 1 < revisions.length ? revisions[idx + 1] : null;
  }, [viewingRevision, revisions]);

  // Fetch the previous revision's content on demand for the "vs previous" diff.
  useEffect(() => {
    if (revisionView !== "diff" || diffBase !== "previous" || !prevRevisionMeta || prevRevisionContent !== null) return;
    let cancelled = false;
    apiFetchJson<RevisionDetail>(`/api/docs/${docId}/revisions/${prevRevisionMeta.id}`)
      .then(result => {
        if (!cancelled && result.ok && result.data) setPrevRevisionContent(result.data.content);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [revisionView, diffBase, prevRevisionMeta, prevRevisionContent, docId]);

  // Local edits that leaving edit mode (or the tab) would throw away. In a
  // live collab session the room already mirrors the body to the server, so
  // only the title draft counts there.
  const collabLive = realtimeEnabled && !collabFatal && !isNewDoc && !!currentUser;
  const hasUnsavedEdits = editing && (isNewDoc
    ? titleDraft.trim() !== "" || draft.trim() !== ""
    : !!doc && ((!collabLive && draft !== doc.content) || titleDraft.trim() !== doc.title));

  // Warn before the tab/window closes with unsaved edits (mirrors FilePage's
  // drawing guard). In-app route changes can't be blocked this way: useBlocker
  // needs a data router and the app mounts a plain <BrowserRouter>.
  useEffect(() => {
    if (!hasUnsavedEdits) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasUnsavedEdits]);

  // The editor's Cancel: confirm first when it would discard work.
  function requestExitEditing() {
    if (hasUnsavedEdits) setDiscardConfirmOpen(true);
    else cancelEditing();
  }

  async function handleRevert() {
    if (!docId || !viewingRevision) return;
    setReverting(true);
    try {
      // Server-side restore: brings back content AND title, and records the
      // auto-changelog ("Restored version from <ISO>") in one atomic step.
      const result = await apiFetchJson<Doc>(`/api/docs/${docId}/revisions/${viewingRevision.id}/restore`, {
        method: "POST",
      });
      if (result.ok && result.data) {
        const data = result.data;
        setDoc(prev => prev ? { ...prev, ...data } : data);
        updateDocTitle(docId, data.title);
        setViewingRevision(null);
        toast({ title: "Document reverted to historical version." });
      } else {
        toast({ title: "Failed to revert.", description: result.error, variant: "destructive" });
      }
    } catch {
      toast({ title: "Could not connect to the server.", variant: "destructive" });
    } finally {
      setReverting(false);
    }
  }

  async function openShareDialog() {
    setShareDialogOpen(true);
    setSharesLoading(true);
    const [sharesResult, membersResult] = await Promise.all([
      apiFetchJson<DocShareMember[]>(`/api/docs/${docId}/shares`),
      apiFetchJson<{ userId: string; name: string; email: string; role: string }[]>(`/api/projects/${projectId}/members`),
    ]);
    if (sharesResult.ok) setDocShares(sharesResult.data ?? []);
    if (membersResult.ok) {
      setShareableMembers((membersResult.data ?? [])
        .filter(m => m.role === "limited" || m.role === "viewer")
        .map(m => ({ userId: m.userId, name: m.name, email: m.email, role: m.role })));
    }
    // Without a connection an empty list would read as "not shared with anyone".
    if (sharesResult.status === 0 || membersResult.status === 0) {
      toast({ title: "Couldn't load who has access.", description: "Could not connect to the server.", variant: "destructive" });
    }
    setSharesLoading(false);
  }

  async function addShare(userId: string, permission: SharePermission) {
    setAddingShareUserId(userId);
    try {
      const result = await apiFetchJson<DocShareMember>(`/api/docs/${docId}/shares`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, permission }),
      });
      if (result.ok && result.data) setDocShares(prev => [...prev.filter(s => s.userId !== userId), result.data!]);
    } finally {
      setAddingShareUserId(null);
    }
  }

  async function updateSharePermission(userId: string, permission: SharePermission) {
    setUpdatingShareUserId(userId);
    try {
      const result = await apiFetchJson(`/api/docs/${docId}/shares/${userId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ permission }),
      });
      if (result.ok) setDocShares(prev => prev.map(s => s.userId === userId ? { ...s, permission } : s));
    } finally {
      setUpdatingShareUserId(null);
    }
  }

  async function removeShare(userId: string) {
    setRemovingShareUserId(userId);
    try {
      const result = await apiFetchJson(`/api/docs/${docId}/shares/${userId}`, { method: "DELETE" });
      if (result.ok) setDocShares(prev => prev.filter(s => s.userId !== userId));
    } finally {
      setRemovingShareUserId(null);
    }
  }

  async function shareFolderWith(userId: string, permission: SharePermission) {
    if (!doc?.folder_id || !projectId) return;
    setFolderShareLoading(true);
    try {
      const result = await apiFetchJson<{ granted: number }>(`/api/projects/${projectId}/folder-shares`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, folderId: doc.folder_id, permission }),
      });
      if (result.ok) {
        const sharesResult = await apiFetchJson<DocShareMember[]>(`/api/docs/${docId}/shares`);
        if (sharesResult.ok) setDocShares(sharesResult.data ?? []);
        toast({ title: `Shared ${result.data?.granted ?? 0} documents in this folder.` });
      }
    } finally {
      setFolderShareLoading(false);
    }
  }

  if (loading) {
    // The reading page's shape (meta line, title, paragraphs) in its exact
    // column, so the real content lands without a layout jump.
    return (
      <DocStateShell>
        <div aria-busy="true" aria-label="Loading document" className="flex flex-col">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="mt-7 h-9 w-2/3" />
          <div className="mt-6 flex flex-col gap-3">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-11/12" />
            <Skeleton className="h-4 w-4/5" />
          </div>
          <Skeleton className="mt-10 h-6 w-1/3" />
          <div className="mt-4 flex flex-col gap-3">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-3/4" />
          </div>
        </div>
      </DocStateShell>
    );
  }

  if (!doc) {
    // Name what happened, the likely reasons, and a way back - not a lone
    // line of red text with an empty top bar.
    return (
      <DocStateShell>
        <div role="alert" className="flex flex-col items-start">
          <FileQuestion className="mb-4 size-6 text-muted-foreground" aria-hidden="true" />
          <h1 className="text-xl font-semibold tracking-tight">{offline ? "Couldn't load this document" : "This document isn't available"}</h1>
          <p className="mt-2 max-w-prose text-sm text-muted-foreground">
            {offline
              ? "Could not connect to the server. Check your connection and reload the page."
              : "It may have been moved to the recycle bin, the link may be wrong, or you may not have access to it."}
          </p>
          <Button variant="outline" size="sm" className="mt-5 gap-1.5" onClick={() => navigate(`/projects/${projectId}`)}>
            <ChevronLeft className="h-3.5 w-3.5" />
            Back to {projectName || "site"}
          </Button>
        </div>
      </DocStateShell>
    );
  }

  if (editing) {
    // Reserve the reading view's outline rail (xl, w-60) so the writing column
    // keeps the same left edge when switching between reading and editing.
    // Always reserve the outline rail (xl): the reading view keeps it even for
    // heading-less docs, so every doc - new, editing, reading - shares one
    // column position.
    // ...except while the Markdown reference is docked beside the page: the
    // main column has already given up the panel's width, so the rail's
    // space goes back to the writing column.
    const reserveOutline = !(markdownHelpOpen && isDesktop);
    // Existing docs: Save is only offered once something changed. New docs
    // light Save up once there's a title or any body text - an empty,
    // untitled draft has nothing worth creating yet.
    const isDirty = isNewDoc
      ? titleDraft.trim() !== "" || draft.trim() !== ""
      : draft !== doc.content || titleDraft.trim() !== doc.title;
    // At rest (existing doc, nothing changed) leaving edit mode loses nothing,
    // so it's a quiet "Done"; once there are edits it becomes "Cancel". A new
    // doc has nothing to be done with, so it always says "Cancel" - but stays
    // a quiet ghost until there's a title or body worth losing.
    const exitLabel = !isNewDoc && !isDirty ? "Done" : "Cancel";
    return (
      <div className="flex h-full flex-col">
        {/* One header for editing: the editable title continues the
            breadcrumb in the app's top bar, with the editor actions at its
            right end - no separate edit bar stacked above the toolbar. */}
        {headerActionSlot && createPortal(
          // Mirrors the reading-mode final crumb so nothing moves on Edit.
          // Horizontally: the slot sits after the bar's gap-1 + its own pl-2
          // (12px) where the reading crumb's chevron sits after the list's
          // gap-1 (4px), so -ml-2 puts this chevron on the same x; gap-2.5
          // (the crumb's gap-1 + px-1.5) then lands the unpadded input text on
          // the crumb text's x. Vertically: pt-0.5 + 20px line + pb-px + the
          // 1px dashed underline is the crumb's 24px box (py-0.5 + 20px), so
          // the text baseline matches too. field-sizing hugs the typed title
          // (or the placeholder for a new doc), with a small floor so an
          // emptied field stays clickable.
          <div className="-ml-2 flex min-w-0 flex-1 items-center gap-2.5">
            <ChevronRight className="hidden h-3.5 w-3.5 shrink-0 text-muted-foreground/50 md:block" aria-hidden="true" />
            <Input
              value={titleDraft}
              onChange={e => setTitleDraft(e.target.value)}
              placeholder="Document title"
              aria-label="Document title"
              className="hidden h-auto w-auto min-w-[4ch] max-w-[40ch] flex-none rounded-none border-0 border-b border-dashed border-foreground/25 bg-transparent px-0 pt-0.5 pb-px text-sm font-medium leading-5 shadow-none [field-sizing:content] placeholder:font-normal placeholder:text-muted-foreground/85 enabled:hover:border-foreground/40 dark:enabled:hover:border-foreground/40 focus-visible:border-solid focus-visible:border-foreground/80 focus-visible:ring-0 md:block md:text-sm"
              autoFocus={isNewDoc}
            />
            <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
            {isDirty && !isNewDoc && !saving && (
              <span className="hidden text-xs text-muted-foreground lg:inline" role="status">Unsaved changes</span>
            )}
            {realtimeEnabled && !isNewDoc && <EditorPresence editors={remoteEditors} />}
            {saveError && <p role="alert" className="text-xs text-destructive">{saveError}</p>}
            {collabFatal && (
              <Button
                variant="destructive"
                size="sm"
                onClick={() => setResetConfirmOpen(true)}
                title="Real-time sync is disabled – click to restore"
                className="gap-1.5"
              >
                <AlertCircle className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Sync disabled</span>
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setMarkdownHelpOpen(true)}
              title="Markdown reference"
              aria-label="Markdown reference"
              className="h-8 w-8 text-muted-foreground hover:text-foreground"
            >
              <HelpCircle className="h-4 w-4" />
            </Button>
            {/* Labelled on wide screens; the pressed state gets the accent
                fill so "raw mode is on" is obvious at a glance. */}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setRawMode(v => !v)}
              title={rawMode ? "Switch to WYSIWYG editor" : "Switch to raw markdown"}
              aria-label={rawMode ? "Switch to WYSIWYG editor" : "Switch to raw markdown"}
              aria-pressed={rawMode}
              className={cn(
                "h-8 gap-1.5 px-2 xl:px-2.5",
                rawMode ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Code2 className="h-4 w-4" />
              <span className="hidden xl:inline">Source</span>
            </Button>
            <Button
              variant={isDirty ? "outline" : "ghost"}
              size="sm"
              onClick={requestExitEditing}
              aria-label={exitLabel}
              title={exitLabel}
              className="gap-1.5"
            >
              {exitLabel === "Cancel" && <X className="h-3.5 w-3.5 sm:hidden" />}
              {exitLabel === "Done" && <Check className="h-3.5 w-3.5 sm:hidden" />}
              <span className="hidden sm:inline">{exitLabel}</span>
            </Button>
            <Button
              size="sm"
              onClick={handleSaveClick}
              disabled={saving || !isDirty}
              aria-label={saving ? "Saving…" : "Save"}
              // Nothing to save yet: recede to a quiet muted chip rather than
              // a half-opacity primary block that outweighs Cancel.
              className={cn("gap-1.5", !saving && !isDirty && "disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100")}
            >
              <Save className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{saving ? "Saving…" : "Save"}</span>
            </Button>
            </div>
          </div>,
          headerActionSlot,
        )}
        {/* Phones: the top bar is too narrow for the title, so it gets its
            own row above the toolbar. */}
        <div className="border-b border-border px-5 py-2 md:hidden">
          <Input
            value={titleDraft}
            onChange={e => setTitleDraft(e.target.value)}
            placeholder="Title"
            aria-label="Document title (mobile)"
            className="h-10 border-0 bg-transparent px-0 text-lg font-semibold shadow-none focus-visible:ring-0"
          />
        </div>

        <div className={cn("flex flex-1 justify-center overflow-hidden px-6", reserveOutline && "xl:pr-[16.5rem]")}>
          <div className="relative w-full max-w-[44rem] overflow-hidden">
            <WysiwygEditor
              key={collabFatal ? "fallback" : "collab"}
              mode={rawMode ? "raw" : "editing"}
              value={draft}
              onChange={setDraft}
              onSave={handleSaveClick}
              autoFocus={!isNewDoc}
              collab={!collabFatal && realtimeEnabled && !isNewDoc && currentUser ? { docId: doc.id, user: currentUser, session: editorSession } : undefined}
              onAwarenessChange={realtimeEnabled && !collabFatal && !isNewDoc ? setRemoteEditors : undefined}
              onCollabFatal={(reason) => {
                setCollabFatal(true);
                setCollabFatalReason(reason || null);
                setRemoteEditors([]);
              }}
              rendererCtx={wysiwygCtx}
              onPasteImage={handlePasteImage}
              placeholder="Start writing… Markdown works, or use the toolbar above."
            />
          </div>
        </div>

        <AlertDialog open={resetConfirmOpen} onOpenChange={setResetConfirmOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Congratulations! You broke it! Real-time sync disabled</AlertDialogTitle>
              <AlertDialogDescription asChild>
                <div className="space-y-2">
                  <p>{collabFatalReason || "This document has exceeded the real-time sync size limit."}</p>
                  <p>Your edits still save, but they won't sync live with other users until sync is restored.</p>
                  <p>Restoring wipes the real-time sync state. Any unsaved in-progress edits from other users will be discarded, so save your own changes first if you don't want to lose them.</p>
                </div>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={resettingCollab}>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={handleResetCollab} disabled={resettingCollab}>
                {resettingCollab ? "Restoring…" : "Restore real-time sync"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog open={discardConfirmOpen} onOpenChange={setDiscardConfirmOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {isNewDoc ? "Discard this new document?" : `Discard changes to “${titleDraft.trim() || doc.title}”?`}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {isNewDoc
                  ? "It hasn't been created yet, so everything you've written will be lost."
                  : "Your edits since you opened the editor haven't been saved. Discarding can't be undone."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep editing</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={cancelEditing}>
                Discard changes
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {/* Markdown reference - a side sheet so the document stays visible
            next to it while you look something up. */}
        {/* Desktop: a side inspector with no scrim, so the document stays
            visible and editable while you compare syntax; phones keep the
            modal sheet. */}
        <Sheet open={markdownHelpOpen} onOpenChange={setMarkdownHelpOpen} modal={!isDesktop}>
          <SheetContent
            side="right"
            overlay={!isDesktop}
            onInteractOutside={isDesktop ? (e) => e.preventDefault() : undefined}
            className="w-full gap-0 sm:max-w-md md:w-[26rem] md:shadow-xl"
          >
            <SheetHeader className="border-b border-border px-6 py-5">
              <SheetTitle>Markdown reference</SheetTitle>
              <SheetDescription>Supported syntax in this editor.</SheetDescription>
            </SheetHeader>
            <div className="flex-1 overflow-y-auto px-6 pt-5 [&_p.text-xs]:text-[13px] [&_p.text-xs]:leading-5">
              <div className="flex flex-col gap-6 pb-8 text-sm">
                <MajorSection title="Everyday syntax">
                <Section title="Headings">
                  <HeadingSamples />
                </Section>
                <Section title="Emphasis">
                  <EmphasisSamples />
                </Section>
                <Section title="Links & images">
                  <RefList items={[[`[link text](https://example.com)`, `Link`], [`[email me](mailto:hello@example.com)`, `Email link`], [`[call](tel:+15551234567)`, `Phone link`], [`![alt text](https://example.com/img.png)`, `Image`], [`![alt](img.png){width=300}`, `Fixed width (px)`], [`![alt](img.png){width=50%}`, `Percentage width`], [`![alt](img.png){width=400 height=200}`, `Width and height`]]} />
                  <p className="text-xs text-muted-foreground mt-1">Allowed URL schemes: <span className="font-mono">http</span>, <span className="font-mono">https</span>, <span className="font-mono">mailto</span>, <span className="font-mono">tel</span>. Other schemes are stripped.</p>
                </Section>
                <Section title="Audio embeds">
                  <RefList items={[[`![song.mp3](song.mp3)`, `Full player (default)`], [`![song.mp3](song.mp3){size=full}`, `Same as default`], [`![song.mp3](song.mp3){size=small}`, `Inline chip`], [`![song.mp3](/api/files/<id>/content)`, `Uploaded file`]]} />
                  <p className="text-xs text-muted-foreground mt-1">Recognised extensions: <span className="font-mono">mp3</span>, <span className="font-mono">wav</span>, <span className="font-mono">ogg</span>, <span className="font-mono">oga</span>, <span className="font-mono">m4a</span>, <span className="font-mono">aac</span>, <span className="font-mono">flac</span>, <span className="font-mono">opus</span>. For uploaded files the extension is read from the alt text. <span className="font-mono">{`{size:small}`}</span> works too. Mid-paragraph embeds always render as <span className="font-mono">small</span>. In small mode: click/drag the waveform to seek, hover the volume icon for the slider. Use the <span className="font-mono">Copy markdown</span> button on an audio file's page to paste a ready-to-use embed.</p>
                </Section>
                <Section title="Document links">
                  <RefList items={[[`[[My Document]]`, `Link by title`], [`[[My Document|custom label]]`, `Link with display text`], [`[[My Document#section]]`, `Link to a heading`], [`[[My Document#section|see this]]`, `Heading link with label`]]} />
                </Section>
                <Section title="Lists">
                  <RefList items={[[`- item`, `Bulleted list item`], [`1. item`, `Numbered list item`]]} />
                </Section>
                <Section title="Task lists">
                  <RefList items={[[`- [x] done`, `Ticked task`], [`- [ ] not done`, `Open task`]]} />
                </Section>
                <Section title="Tables">
                  <Code>{`| Col A | Col B |
|-------|-------|
| one   | two   |`}</Code>
                </Section>
                <Section title="Code">
                  <Code>{`\`inline code\`\n\n\`\`\`typescript\nconst x = 42;\n\`\`\``}</Code>
                  <p className="text-xs text-muted-foreground mt-1">Supported languages: TypeScript, JavaScript, Python, Rust, Go, Java, Bash, SQL, JSON, and more.</p>
                </Section>
                <Section title="Blockquote">
                  <Code>{`> This is a blockquote.`}</Code>
                </Section>
                <Section title="Comments">
                  <Code>{`%% hidden note for editors %%`}</Code>
                  <p className="text-xs text-muted-foreground mt-1">Inline only – text between <span className="font-mono">%%</span> markers is stripped from the rendered output.</p>
                </Section>
                <Section title="Callouts">
                  <Code>{`> [!note]\n> This is a note.\n\n> [!warning] Watch out\n> Something to be careful about.\n\n> [!tip]+ Foldable tip\n> This starts open.\n\n> [!danger]- Foldable danger\n> This starts closed.`}</Code>
                  <p className="text-xs text-muted-foreground mt-1">Types: <span className="font-mono">note</span>, <span className="font-mono">info</span>, <span className="font-mono">tip</span>, <span className="font-mono">success</span>, <span className="font-mono">warning</span>, <span className="font-mono">danger</span>, <span className="font-mono">bug</span>, <span className="font-mono">question</span>, <span className="font-mono">quote</span>, <span className="font-mono">example</span>, <span className="font-mono">abstract</span>, <span className="font-mono">todo</span>, <span className="font-mono">failure</span>.</p>
                  <p className="text-xs text-muted-foreground mt-1">Aliases: <span className="font-mono">summary</span>/<span className="font-mono">tldr</span> → abstract, <span className="font-mono">hint</span>/<span className="font-mono">important</span> → tip, <span className="font-mono">check</span>/<span className="font-mono">done</span> → success, <span className="font-mono">help</span>/<span className="font-mono">faq</span> → question, <span className="font-mono">caution</span>/<span className="font-mono">attention</span> → warning, <span className="font-mono">fail</span>/<span className="font-mono">missing</span> → failure, <span className="font-mono">error</span> → danger, <span className="font-mono">cite</span> → quote.</p>
                </Section>
                <Section title="Horizontal rule">
                  <Code>{`---`}</Code>
                </Section>
                <Section title="Dice roller">
                  <RefList items={[[`\`dice: 1d20\``, `Standard roll`], [`\`dice: 2d6+1d4+3\``, `Compound expression`], [`\`dice: 4d6kh3\``, `Keep highest 3`], [`\`dice: 4d6kl3\``, `Keep lowest 3`], [`\`dice: 2d8r1\``, `Reroll 1s (unlimited)`], [`\`dice: 2d8r<3\``, `Reroll less than 3`], [`\`dice: 2d8r>5\``, `Reroll greater than 5`], [`\`dice: 2d8r1r3\``, `Reroll 1s and 3s`], [`\`dice: 4d6kh3r1\``, `Keep highest 3, reroll 1s`], [`\`dice: 2d10ro<2\``, `Reroll once if less than 2`], [`\`dice: 2dF\``, `Fate/Fudge dice (−1, 0, +1)`], [`\`dice: 1d[2,4,6,8]\``, `Custom numeric faces`], [`\`dice: 1d[fire,ice]\``, `Random string table`], [`\`dice: 2d6[Fire]\``, `Inline label`], [`\`dice: 2d6%4\``, `Modulus`], [`\`dice: 2d6**2\``, `Exponentiation`], [`\`dice: floor(2d6/3)\``, `Maths function`], [`\`dice: (2d6+1d4)*2\``, `Grouping with parentheses`], [`\`dice: 1d20 Attack Roll\``, `Overall label`], [`\`dice: 1d20+5 \\ +5 for initiative\``, `Label after a separator`]]} />
                  <p className="text-xs text-muted-foreground mt-1">Click the die icon to roll. Click again to re-roll. Hover the result for a full breakdown. Maths functions: <span className="font-mono">floor</span>, <span className="font-mono">ceil</span>, <span className="font-mono">round</span>, <span className="font-mono">abs</span>.</p>
                </Section>
                </MajorSection>

                <Separator />

                <MajorSection title="Advanced: frontmatter">
                  <Section title="YAML metadata block">
                    <Code>{`---\ntitle: My Document\nsidebar_position: 1\nhide_title: false\ntags: [api, internal]\ndescription: A short summary used for share-link previews.\ncover: /api/files/abc123/content\nimage: /api/files/abc123/content\n---`}</Code>
                    <p className="text-xs text-muted-foreground mt-1">Optional YAML block at the very top of the document. Recognised keys: <span className="font-mono">title</span> (overrides the document name in the rendered view), <span className="font-mono">sidebar_position</span> (sort order in the navigation tree), <span className="font-mono">hide_title</span>, <span className="font-mono">tags</span> (inline <span className="font-mono">[a, b]</span> or YAML list), <span className="font-mono">description</span> (overrides the auto-extracted first-paragraph summary used for <span className="font-mono">og:description</span> on share links), <span className="font-mono">cover</span> (URL or <span className="font-mono">/api/files/&lt;id&gt;/content</span> path shown as a full-width header image at the top of the page), <span className="font-mono">image</span> (URL or <span className="font-mono">/api/files/&lt;id&gt;/content</span> path used for <span className="font-mono">og:image</span> on share links).</p>
                  </Section>
                </MajorSection>
              </div>
            </div>
          </SheetContent>
        </Sheet>

        <Dialog open={changelogDialogOpen} onOpenChange={open => { if (!saving) setChangelogDialogOpen(open); }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>What did you change?</DialogTitle>
              <DialogDescription>
                {changelogMode === "enforced"
                  ? "A changelog entry is required before saving."
                  : "Leave a brief note describing your changes. This will appear in the document history."}
              </DialogDescription>
            </DialogHeader>
            <Textarea
              value={changelogText}
              onChange={e => setChangelogText(e.target.value)}
              onKeyDown={e => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  if (!saving && !(changelogMode === 'enforced' && !changelogText.trim())) {
                    setChangelogDialogOpen(false);
                    handleSave(changelogText.trim() || undefined);
                  }
                }
              }}
              placeholder="e.g. Fixed typo in introduction, added new section on deployment…"
              aria-label="Changelog note"
              className="min-h-[80px]"
              autoFocus
            />
            <DialogFooter>
              <Button variant="ghost" onClick={() => setChangelogDialogOpen(false)} disabled={saving}>
                Cancel
              </Button>

              <Button
                disabled={saving || (changelogMode === "enforced" && !changelogText.trim())}
                onClick={() => {
                  setChangelogDialogOpen(false);
                  handleSave(changelogText.trim() || undefined);
                }}
              >
                {saving ? "Saving…" : "Save"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  const headings = docOutlineHeadings(doc);
  const shownContent = viewingRevision ? viewingRevision.content : doc.content;
  const isEditor = myRole === "editor" || myRole === "admin" || myRole === "owner" || myPermission === "edit";
  const isAdmin = myRole === "admin" || myRole === "owner";
  // Structural changes (move, recycle bin) need a project-level editor role - a
  // per-doc edit share only covers content (the API ignores/refuses the rest).
  // The site's home doc is pinned, as in the File Manager.
  const isHomeDoc = (allDocs.find(d => d.id === docId) as { is_home?: number } | undefined)?.is_home === 1;
  const canManageDoc = (myRole === "editor" || isAdmin) && !isHomeDoc;

  return (
    <div className="flex min-h-full">
      {/* Article */}
      <div className="flex-1 min-w-0 px-4 pb-24 pt-6 sm:px-6 sm:pt-10">
        {isEditor && (
          <input
            ref={coverInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={e => { const f = e.target.files?.[0]; if (f) void handleCoverFile(f); e.target.value = ""; }}
          />
        )}
        {(() => {
          const cover = parseFrontmatter(viewingRevision ? viewingRevision.content : doc.content).cover;
          if (!cover) return null;
          const editable = isEditor && !viewingRevision;
          return (
            <DocCoverImage
              src={cover}
              projectId={projectId ?? ""}
              onReplace={editable ? () => coverInputRef.current?.click() : undefined}
              onRemove={editable ? handleRemoveCover : undefined}
              busy={coverBusy}
            />
          );
        })()}
        {/* Rendered below the cover image (whose -mt-10 full-bleed pull would
            cover anything above it) and OUTSIDE the md:relative column below,
            so the absolutely-positioned top-right action toolbar can never
            overlap it. */}
        {viewingRevision && (
          <div className="mx-auto max-w-[44rem]">
            <HistoryBanner
              editorName={(() => {
                if (viewingRevision.contributors) {
                  try {
                    const cs = JSON.parse(viewingRevision.contributors) as { id: string; name: string }[];
                    if (cs.length > 1) return cs.map(c => c.name).join(", ");
                  } catch { /* */ }
                }
                return viewingRevision.editor_name;
              })()}
              createdAt={viewingRevision.created_at}
              title={viewingRevision.title && viewingRevision.title !== doc.title ? viewingRevision.title : undefined}
              onBack={() => setViewingRevision(null)}
              onRevert={isEditor ? handleRevert : undefined}
              reverting={reverting}
              showingDiff={revisionView === "diff"}
              onToggleDiff={() => setRevisionView(v => (v === "diff" ? "rendered" : "diff"))}
              className="mb-6"
            />
          </div>
        )}
        <div className="mx-auto max-w-[44rem] md:relative">
          {/* Top-right actions */}
          {/* Phones: float right so "Last updated" shares the row (the meta
              line below is given the same 40px height). */}
          {(() => { const bar = (
          // Plain ghost tools, then Edit (outline - the one emphasised action),
          // with the overflow menu always rightmost. Every control shares one
          // height: 40px inline on phones, 32px in the desktop top bar.
          <div className={cn("flex items-center justify-end gap-1.5", !isDesktop && "max-md:float-right max-md:ml-3 max-md:mb-2")}>
            {headings.length > 0 && (
              <Button variant="ghost" size="icon" className={cn(TOOL_ICON_BUTTON, "xl:hidden")} title="Outline" aria-label="Outline" onClick={() => setOutlineSheetOpen(true)}>
                <ListTree className="h-4 w-4" />
              </Button>
            )}
            <ExportPdfDialog
              open={exportOpen}
              onOpenChange={setExportOpen}
              onExport={() => setExportedContent(shownContent)}
              documentName={parseFrontmatter(viewingRevision ? viewingRevision.content : doc.content).title ?? doc.title}
              hasAiSummary={!viewingRevision && aiEnabled && !!doc.ai_summary}
              hasLastUpdated={!viewingRevision && doc.show_last_updated !== 0}
            />
          {isEditor && (
            <>
              <Button variant="ghost" size="sm" title="View history" onClick={openHistory} className="h-11 w-11 gap-1.5 px-0 max-sm:h-11 sm:w-auto sm:px-2.5 md:h-8">
                <History className="h-4 w-4 text-muted-foreground" />
                <span className="hidden sm:inline">History</span>
              </Button>
              <HistorySheet
                open={historyOpen}
                onOpenChange={setHistoryOpen}
                revisions={revisions}
                selectedId={viewingRevision?.id}
                loading={loadingRevision}
                onSelect={viewRevision}
                currentTitle={doc.title}
                onSelectCurrent={() => setViewingRevision(null)}
                hasMore={revisionsHasMore}
                loadingMore={loadingMoreRevisions}
                onLoadMore={loadMoreRevisions}
              />
              {isAdmin && (
                <>
                  <Dialog open={shareDialogOpen} onOpenChange={setShareDialogOpen}>
                    {/* Opened from a menu (like Document settings): focus the
                        dialog, not a ring on the close button. */}
                    <DialogContent className="sm:max-w-md" onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).focus(); }}>
                      <DialogHeader>
                        <DialogTitle>Document access</DialogTitle>
                        <DialogDescription>
                          Let limited members read this document, or let viewers edit it. Site roles are unchanged.
                        </DialogDescription>
                      </DialogHeader>
                      <div className="flex flex-col gap-4 py-2">
                        <div className="flex flex-col gap-2">
                          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Shared with</p>
                          {sharesLoading ? (
                            <div className="flex flex-col divide-y divide-border rounded-md border border-border">
                              {[0, 1].map(i => (
                                <div key={i} className="flex items-center gap-3 px-3 py-2.5">
                                  <Skeleton className="size-7 shrink-0 rounded-full" />
                                  <Skeleton className="h-4 w-32 flex-1" />
                                  <Skeleton className="h-7 w-[80px] shrink-0 rounded-md" />
                                  <Skeleton className="size-7 shrink-0 rounded-md" />
                                </div>
                              ))}
                            </div>
                          ) : docShares.length === 0 ? (
                            <p className="rounded-md border border-dashed border-border px-3 py-2.5 text-sm text-muted-foreground">Not shared with anyone yet.</p>
                          ) : (
                              <div className="flex flex-col divide-y divide-border rounded-md border border-border">
                                {docShares.map(share => (
                                  <div key={share.userId} className="flex items-center gap-3 px-3 py-2.5">
                                    <UserProfileCard userId={share.userId} name={share.name}>
                                      <button type="button" className="-mx-1 flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded px-1 py-0.5 text-left transition-colors hover:bg-muted/50">
                                        <UserAvatar userId={share.userId} name={share.name} className="size-7 shrink-0 text-xs" />
                                        <span className="truncate text-sm font-medium">{share.name}</span>
                                      </button>
                                    </UserProfileCard>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      <Select
                                        value={share.permission}
                                        onValueChange={val => updateSharePermission(share.userId, val as SharePermission)}
                                        disabled={updatingShareUserId === share.userId}
                                      >
                                        <SelectTrigger className="h-7 w-[80px] text-xs">
                                          <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                          <SelectItem value="view">View</SelectItem>
                                          <SelectItem value="edit">Edit</SelectItem>
                                        </SelectContent>
                                      </Select>
                                      <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-7 w-7 text-destructive hover:text-destructive"
                                        onClick={() => removeShare(share.userId)}
                                        disabled={removingShareUserId === share.userId}
                                        title="Revoke access"
                                      >
                                        <Trash2 className="h-3.5 w-3.5" />
                                      </Button>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                          {sharesLoading && (
                            <div className="flex flex-col gap-2">
                              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Add member</p>
                              <div className="flex flex-col divide-y divide-border rounded-md border border-border">
                                {[0, 1].map(i => (
                                  <div key={i} className="flex items-center gap-3 px-3 py-2.5">
                                    <Skeleton className="size-7 shrink-0 rounded-full" />
                                    <Skeleton className="h-4 w-40 flex-1" />
                                    <Skeleton className="h-7 w-[80px] shrink-0 rounded-md" />
                                    <Skeleton className="size-7 shrink-0 rounded-md" />
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                          {!sharesLoading && shareableMembers.filter(m => !docShares.some(s => s.userId === m.userId)).length > 0 && (
                            <div className="flex flex-col gap-2">
                              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Add member</p>
                              <div className="flex flex-col divide-y divide-border rounded-md border border-border">
                                {shareableMembers
                                  .filter(m => !docShares.some(s => s.userId === m.userId))
                                  .map(member => {
                                    // Viewers already have read access project-wide, so a 'view' share would be a no-op - default to 'edit' for them.
                                    const defaultPerm: SharePermission = member.role === "viewer" ? "edit" : "view";
                                    const selectedPerm = pendingAddPermission[member.userId] ?? defaultPerm;
                                    return (
                                      <div key={member.userId} className="flex items-center gap-3 px-3 py-2.5">
                                        <UserProfileCard userId={member.userId} name={member.name}>
                                          <button type="button" className="-mx-1 flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded px-1 py-0.5 text-left transition-colors hover:bg-muted/50">
                                            <UserAvatar userId={member.userId} name={member.name} className="size-7 shrink-0 text-xs" />
                                            <span className="truncate text-sm font-medium">{member.name} <span className="text-xs font-normal text-muted-foreground">· {member.role}</span></span>
                                          </button>
                                        </UserProfileCard>
                                        <div className="flex items-center gap-1.5 shrink-0">
                                          <Select
                                            value={selectedPerm}
                                            onValueChange={val => setPendingAddPermission(prev => ({ ...prev, [member.userId]: val as SharePermission }))}
                                          >
                                            <SelectTrigger className="h-7 w-[80px] text-xs">
                                              <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                              {member.role !== "viewer" && <SelectItem value="view">View</SelectItem>}
                                              <SelectItem value="edit">Edit</SelectItem>
                                            </SelectContent>
                                          </Select>
                                          <Button
                                            variant="ghost"
                                            size="icon"
                                            className="h-7 w-7"
                                            onClick={() => addShare(member.userId, selectedPerm)}
                                            disabled={addingShareUserId === member.userId}
                                            title="Grant access"
                                          >
                                            <UserPlus className="h-3.5 w-3.5" />
                                          </Button>
                                          {doc?.folder_id && (
                                            <Button
                                              variant="ghost"
                                              size="sm"
                                              className="h-7 px-2 text-xs"
                                              onClick={() => shareFolderWith(member.userId, selectedPerm)}
                                              disabled={folderShareLoading}
                                              title="Share all docs in this folder"
                                            >
                                              Folder
                                            </Button>
                                          )}
                                        </div>
                                      </div>
                                    );
                                  })}
                              </div>
                            </div>
                          )}
                          {!sharesLoading && shareableMembers.length === 0 && (
                            <p className="text-xs text-muted-foreground">Only viewers and limited members can be added here, and this site has none yet. Invite them from Site settings → People &amp; access.</p>
                          )}
                        </div>
                    </DialogContent>
                  </Dialog>
                </>
              )}
              <Dialog open={docSettingsOpen} onOpenChange={setDocSettingsOpen}>
                {/* Opened from a menu: focus the dialog itself rather than
                    painting a focus ring on its first icon button. */}
                <DialogContent className="sm:max-w-md" onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).focus(); }}>
                  <DialogHeader>
                    <DialogTitle>Document settings</DialogTitle>
                    <DialogDescription>Who can read this document, and how its page is displayed.</DialogDescription>
                  </DialogHeader>
                  <div className="flex flex-col gap-6 py-2">
                    {/* Effective visibility first (what readers actually get),
                        then the document's own override as a separate row. */}
                    <div className="flex flex-col gap-5">
                      <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3.5 py-3">
                        <div className="flex min-w-0 items-start gap-3">
                          <span className={cn(
                            "mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full ring-1 ring-inset",
                            doc.published_at || projectPublishedAt
                              ? "bg-emerald-500/10 text-emerald-700 ring-emerald-500/20 dark:text-emerald-300"
                              : "bg-muted text-muted-foreground ring-border",
                          )}>
                            {doc.published_at || projectPublishedAt ? <Globe className="h-4 w-4" /> : <Lock className="h-4 w-4" />}
                          </span>
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <p className="text-sm font-medium">
                              {projectPublishedAt ? "Public – inherited from site" : doc.published_at ? "Public" : "Private"}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {projectPublishedAt && !doc.published_at
                                ? "Anyone with the link can read this document while the site is published – no need to publish it on its own."
                                : doc.published_at || projectPublishedAt
                                  ? "Anyone with the link can read this document."
                                  : "Only site members can see this document."}
                            </p>
                          </div>
                        </div>
                        {(doc.published_at || projectPublishedAt) && (
                          <Button
                            variant="outline"
                            size="icon"
                            className="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground"
                            onClick={() => {
                              navigator.clipboard.writeText(`${window.location.origin}/s/${projectId}/${docId}`);
                              toast({ title: "Link copied to clipboard." });
                            }}
                            title="Copy link"
                            aria-label="Copy link"
                          >
                            <Link className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                      {/* While the site is published a per-doc Publish would be
                          a dead control, so the row is dropped (the card above
                          says why). Unpublish stays if the doc carries its own
                          flag (it outlives the site's). */}
                      {!(projectPublishedAt && !doc.published_at) && (
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex flex-col gap-0.5">
                            <Label className="text-sm font-medium">Publish this document on its own</Label>
                            <p className="text-xs text-muted-foreground">
                              {projectPublishedAt
                                ? "Also published on its own, so it stays public if the site is unpublished."
                                : "Make just this document public while the rest of the site stays private."}
                            </p>
                          </div>
                          <Button
                            variant={doc.published_at ? "outline" : "default"}
                            size="sm"
                            className="shrink-0"
                            disabled={togglingPublish}
                            onClick={handleTogglePublish}
                          >
                            {togglingPublish ? "Saving…" : doc.published_at ? "Unpublish" : "Publish"}
                          </Button>
                        </div>
                      )}
                    </div>
                    <p className="-mb-2 pt-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/80">Display</p>
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex flex-col gap-1">
                        <Label htmlFor="show-heading" className="text-sm font-medium cursor-pointer">
                          Show page heading
                        </Label>
                        <p className="text-xs text-muted-foreground">
                          Adds the title above the content. Leave off if the doc starts with its own heading.
                        </p>
                      </div>
                      <Switch
                        id="show-heading"
                        checked={doc.show_heading !== 0}
                        onCheckedChange={handleToggleHeading}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex flex-col gap-1">
                        <Label htmlFor="show-last-updated" className="text-sm font-medium cursor-pointer">
                          Show last updated
                        </Label>
                        <p className="text-xs text-muted-foreground">
                          Display when the document was last modified.
                        </p>
                      </div>
                      <Switch
                        id="show-last-updated"
                        checked={doc.show_last_updated !== 0}
                        onCheckedChange={handleToggleLastUpdated}
                      />
                    </div>
                  </div>
                </DialogContent>
              </Dialog>
            </>
          )}
            {isEditor && (
              <Button variant="outline" size="sm" onClick={startEditing} title="Edit document" className="h-11 gap-1.5 px-3 max-sm:h-11 md:h-8">
                <Pencil className="h-3.5 w-3.5" />
                Edit
              </Button>
            )}
            {/* Occasional tools live in one labelled menu instead of a row of
                look-alike glyphs. Items keep their old titles for tests. */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className={TOOL_ICON_BUTTON} title="More actions" aria-label="More actions">
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-[220px] [&_svg]:size-4 [&_[role=menuitem]:not([data-variant=destructive])_svg]:text-muted-foreground">
                <DropdownMenuItem onSelect={copyDocLink}>
                  <Link /> Copy link
                </DropdownMenuItem>
                {canManageDoc && (
                  <DropdownMenuItem onSelect={() => { void openMove(); }}>
                    <FolderInput /> Move to folder…
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem title="Export as PDF" onSelect={() => setExportOpen(true)}>
                  <FileDown /> Export as PDF
                </DropdownMenuItem>
                {!viewingRevision && aiEnabled && aiSummarizationType === "manual" && (
                  <DropdownMenuItem title="Generate AI summary" disabled={aiSummaryLoading} onSelect={() => { void generateSummary(); }}>
                    <Sparkles /> Generate AI summary
                  </DropdownMenuItem>
                )}
                {isEditor && !viewingRevision && !parseFrontmatter(doc.content).cover && (
                  <DropdownMenuItem title="Add header image" disabled={coverBusy} onSelect={() => coverInputRef.current?.click()}>
                    <ImagePlus /> Add header image
                  </DropdownMenuItem>
                )}
                {isEditor && (
                  <>
                    <DropdownMenuSeparator />
                    {isAdmin && (
                      <DropdownMenuItem title="Manage limited viewer access" onSelect={() => { void openShareDialog(); }}>
                        <Users /> Manage access
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem title="Document settings" onSelect={() => setDocSettingsOpen(true)}>
                      <Settings /> Document settings
                    </DropdownMenuItem>
                  </>
                )}
                {canManageDoc && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onSelect={() => setTrashConfirmOpen(true)}>
                      <Trash2 /> Move to recycle bin
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
            {canManageDoc && (
              <>
                {/* Move-to-folder picker - same rows as the File Manager's. */}
                <Dialog open={moveOpen} onOpenChange={setMoveOpen}>
                  {/* Opened from a menu while the folder list is still loading,
                      so Radix's default lands a focus ring on the close button. */}
                  <DialogContent className="sm:max-w-xs" onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).focus(); }}>
                    <DialogHeader>
                      <DialogTitle>Move "{doc.title}"</DialogTitle>
                      <DialogDescription>Choose a destination folder.</DialogDescription>
                    </DialogHeader>
                    <div className="flex max-h-72 flex-col gap-1 overflow-y-auto">
                      {moveFolders === null ? (
                        <div className="flex flex-col gap-1.5 py-1">
                          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-9 w-full" />)}
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={moving || doc.folder_id === null}
                            onClick={() => handleMoveTo(null)}
                            className="flex items-center gap-2 rounded-sm px-2 py-2 text-left text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                          >
                            <House className="h-4 w-4 shrink-0 text-primary/70" aria-hidden="true" />
                            <span className="truncate">{projectName} (home)</span>
                            {doc.folder_id === null && <CurrentFolderMark />}
                          </button>
                          {moveDestinations.map(({ folder: f, label }) => (
                            <button
                              key={f.id}
                              type="button"
                              disabled={moving || doc.folder_id === f.id}
                              onClick={() => handleMoveTo(f.id)}
                              title={label}
                              className="flex items-center gap-2 rounded-sm px-2 py-2 text-left text-sm hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                            >
                              <Folder className="h-4 w-4 shrink-0 text-primary/70" aria-hidden="true" />
                              <span className="truncate">{label}</span>
                              {doc.folder_id === f.id && <CurrentFolderMark />}
                            </button>
                          ))}
                          {moveDestinations.length === 0 && (
                            <p className="px-2 py-2 text-sm text-muted-foreground">No folders yet.</p>
                          )}
                        </>
                      )}
                    </div>
                  </DialogContent>
                </Dialog>
                <AlertDialog open={trashConfirmOpen} onOpenChange={open => { if (!trashing) setTrashConfirmOpen(open); }}>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Move "{doc.title}" to the recycle bin?</AlertDialogTitle>
                      <AlertDialogDescription>
                        It can be restored from the recycle bin for 30 days.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel disabled={trashing}>Cancel</AlertDialogCancel>
                      <AlertDialogAction
                        variant="destructive"
                        onClick={e => { e.preventDefault(); void handleMoveToTrash(); }}
                        disabled={trashing}
                      >
                        {trashing ? "Moving…" : "Move to recycle bin"}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </>
            )}
          </div>
          );
          // Desktop: the reading actions live in the app top bar, exactly where
          // the editing actions (Cancel / Save) appear, so Edit and Save swap
          // in place. Phones keep them inline beside the meta line.
          return isDesktop && headerActionSlot ? createPortal(bar, headerActionSlot) : bar;
          })()}
          {/* Without the meta line there's nothing to sit beside the floated
              actions on phones, so clear them instead of indenting the title. */}
          {(viewingRevision || doc.show_last_updated === 0) && <div className="max-md:clear-both" />}

          <article data-pdf-print-target className="reading-prose prose prose-neutral dark:prose-invert max-w-none">
            {(() => {
              const fm = parseFrontmatter(viewingRevision ? viewingRevision.content : doc.content);
              const showHeading = fm.hide_title !== undefined ? !fm.hide_title : doc.show_heading !== 0;
              const headingTitle = fm.title ?? doc.title;
              return showHeading && <h1 data-pdf-title className="text-balance">{headingTitle}</h1>;
            })()}
            {!viewingRevision && doc.show_last_updated !== 0 && (
              <p data-pdf-last-updated className="not-prose mb-2 text-[13px] text-muted-foreground max-md:flex max-md:min-h-11 max-md:items-center sm:-mt-2 sm:mb-3 sm:text-sm">
                <span className="whitespace-nowrap">Last updated {timeAgo(doc.updated_at)}</span>
                <span className="hidden whitespace-nowrap sm:inline">&nbsp;· {calcReadingTime(doc.content)}</span>
              </p>
            )}
            {/* End the phone float row here so the document body never lays
                out beside the floated actions. */}
            <div aria-hidden="true" className="max-md:clear-both" />
            {!viewingRevision && aiEnabled && (aiSummaryLoading || doc.ai_summary) && (
              <div data-pdf-ai-summary className="not-prose mb-6 rounded-lg border border-violet-200 bg-violet-50 px-4 py-3 dark:border-violet-900 dark:bg-violet-950/30">
                <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-violet-600 dark:text-violet-400">
                  <Sparkles className="h-3.5 w-3.5" />
                  AI Summary
                </p>
                {aiSummaryLoading ? (
                  <div className="space-y-2 pt-0.5">
                    <Skeleton className="h-3.5 w-full bg-violet-200/60 dark:bg-violet-800/40" />
                    <Skeleton className="h-3.5 w-5/6 bg-violet-200/60 dark:bg-violet-800/40" />
                    <Skeleton className="h-3.5 w-4/6 bg-violet-200/60 dark:bg-violet-800/40" />
                  </div>
                ) : (
                  <div className="prose prose-sm prose-violet dark:prose-invert max-w-none text-violet-900/80 dark:text-violet-200/80 [&_ul]:my-1 [&_li]:my-0">
                    <ReactMarkdown remarkPlugins={remarkPlugins} components={markdownComponents} urlTransform={wikilinkUrlTransform}>
                      {doc.ai_summary ?? ""}
                    </ReactMarkdown>
                  </div>
                )}
              </div>
            )}
            {viewingRevision && revisionView === "diff" ? (
              <div className="not-prose">
                {/* A real segmented control (shadcn Tabs: arrow keys, selected
                    state announced, 28px targets) with the explanation on its
                    own line instead of squeezed beside 24px raw buttons. */}
                <div className="mb-4 flex flex-col gap-1.5">
                  <div className="flex items-center gap-2.5">
                  <span id="diff-base-label" className="text-sm text-muted-foreground">Compare with</span>
                  <Tabs value={diffBase} onValueChange={v => setDiffBase(v as "current" | "previous")}>
                    <TabsList aria-labelledby="diff-base-label" className="h-9">
                      <TabsTrigger value="current" className="h-7 text-xs">Current version</TabsTrigger>
                      <TabsTrigger
                        value="previous"
                        className="h-7 text-xs"
                        disabled={!prevRevisionMeta}
                        title={prevRevisionMeta ? undefined : "No older revision is loaded to compare against."}
                      >
                        Previous save
                      </TabsTrigger>
                    </TabsList>
                  </Tabs>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {diffBase === "current"
                      ? "Changes between this version and the live document."
                      : "What this save changed compared to the previous version."}
                  </p>
                </div>
                {diffBase === "previous" && !prevRevisionMeta ? (
                  <p className="text-sm text-muted-foreground">This is the oldest loaded revision – there is no previous version to compare against.</p>
                ) : diffBase === "previous" && prevRevisionContent === null ? (
                  <p className="text-sm text-muted-foreground">Loading previous version…</p>
                ) : (
                  <Suspense fallback={<p className="text-sm text-muted-foreground">Loading diff…</p>}>
                    <RevisionDiff
                      original={diffBase === "current" ? viewingRevision.content : prevRevisionContent!}
                      modified={diffBase === "current" ? doc.content : viewingRevision.content}
                    />
                  </Suspense>
                )}
              </div>
            ) : shownContent.trim() ? (
              <>
                <div className="not-prose pdf-print-hide">
                  <WysiwygEditor
                    mode="reading"
                    value={shownContent}
                    rendererCtx={wysiwygCtx}
                  />
                </div>
                {(exportOpen || exportedContent === shownContent) && (
                  <PrintCopy content={shownContent} components={pdfMarkdownComponents} />
                )}
              </>
            ) : (
              <p className="not-prose text-sm italic text-muted-foreground">
                This page has no content yet.
              </p>
            )}
          </article>

          {(() => {
            const tags: string[] = doc.tags ? JSON.parse(doc.tags) : [];
            if (!tags.length) return null;
            return (
              // A labelled list of real links (open in new tab, copy URL), each
              // a 28px target (32px on phones) - the 22px pills fell under the
              // 24px minimum and read as static badges.
              <nav aria-label="Tags" className="not-prose mt-8 flex flex-wrap gap-1.5">
                {tags.map(tag => (
                  <RouterLink
                    key={tag}
                    to={`/projects/${projectId}/tags/${encodeURIComponent(tag)}`}
                    className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/35 max-sm:h-8"
                  >
                    <Tag className="size-3 shrink-0" aria-hidden="true" />
                    {tag}
                  </RouterLink>
                ))}
              </nav>
            );
          })()}

          {(() => {
            const idx = allDocs.findIndex(d => d.id === docId);
            if (idx === -1 || allDocs.length < 2) return null;
            const prevDoc = idx > 0 ? allDocs[idx - 1] : null;
            const nextDoc = idx < allDocs.length - 1 ? allDocs[idx + 1] : null;
            return (
              <div className="not-prose mt-12 flex justify-between gap-4">
                {prevDoc ? (
                  <button
                    onClick={() => navigate(`/projects/${projectId}/docs/${prevDoc.id}`)}
                    className="group flex flex-col gap-0.5 rounded-lg border border-border bg-card p-4 text-left transition-colors hover:bg-accent w-[calc(50%-8px)]"
                  >
                    <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                      <ChevronLeft className="h-3.5 w-3.5" /> Previous
                    </span>
                    <span className="text-sm font-medium text-foreground truncate">{prevDoc.title}</span>
                  </button>
                ) : <div />}
                {nextDoc ? (
                  <button
                    onClick={() => navigate(`/projects/${projectId}/docs/${nextDoc.id}`)}
                    className="group flex flex-col gap-0.5 rounded-lg border border-border bg-card p-4 text-right transition-colors hover:bg-accent w-[calc(50%-8px)] items-end ml-auto"
                  >
                    <span className="flex items-center justify-end gap-1.5 text-xs font-medium text-muted-foreground">
                      Next <ChevronRight className="h-3.5 w-3.5" />
                    </span>
                    <span className="text-sm font-medium text-foreground truncate">{nextDoc.title}</span>
                  </button>
                ) : <div />}
              </div>
            );
          })()}

        </div>
      </div>

      {headings.length > 0 && (
        <Sheet open={outlineSheetOpen} onOpenChange={setOutlineSheetOpen}>
          <SheetContent side="bottom" className="max-h-[70vh] gap-0 p-0 xl:hidden">
            <SheetHeader className="px-5 pb-2 pt-5">
              <SheetTitle className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground/80">Outline</SheetTitle>
              <SheetDescription className="sr-only">Jump to a section of this document.</SheetDescription>
            </SheetHeader>
            <div className="overflow-y-auto px-5 pb-6">
              <DocOutline
                headings={headings}
                activeId={activeHeadingId}
                className="[&>button]:min-h-10 [&>button]:text-sm"
                onSelect={id => {
                  lastHashScrollRef.current = `${docId ?? ""}#${id}`;
                  navigate(`#${id}`, { replace: true });
                  scrollToHash(id);
                  setOutlineSheetOpen(false);
                }}
              />
            </div>
          </SheetContent>
        </Sheet>
      )}

      {/* Outline rail - always present at xl (empty for heading-less docs)
          so the article column never shifts between docs or modes. */}
      <aside className="hidden xl:block w-60 shrink-0 py-10 pl-0 pr-4" aria-hidden={headings.length === 0 || undefined}>
      {headings.length > 0 && (
        <>
          {/* Sticky offset equals the aside's top padding (py-10) so the rail
              doesn't jump when scrolling starts. */}
          <div className="sticky top-10">
            <p className="mb-3 text-[11px] font-medium uppercase tracking-wider text-muted-foreground/80">
              Outline
            </p>
            {/* pr-3 keeps the hover scrollbar (absolute, right edge) off the entries */}
            <ScrollArea className="max-h-[calc(100vh-8rem)] pr-3">
              <DocOutline
                headings={headings}
                activeId={activeHeadingId}
                onSelect={id => {
                  // Pre-set the guard so the hash effect doesn't double-fire;
                  // scroll directly so re-clicking the same heading still jumps.
                  lastHashScrollRef.current = `${docId ?? ""}#${id}`;
                  navigate(`#${id}`, { replace: true });
                  scrollToHash(id);
                }}
              />
            </ScrollArea>
          </div>
        </>
      )}
      </aside>
    </div>
  );
}
