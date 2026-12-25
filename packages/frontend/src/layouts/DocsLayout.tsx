import { Suspense, useState, useEffect, useLayoutEffect, useCallback, useRef, type Dispatch, type SetStateAction } from "react";
import { useSwipeGesture } from "@/hooks/useSwipeGesture";
import { useSiteTreeRefresh } from "@/hooks/useSiteTreeRefresh";
import { SearchPalette } from "@/components/SearchPalette";
import { cn } from "@/lib/utils";
import { Outlet, useMatch, useNavigate, useLocation, NavLink } from "react-router-dom";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogClose } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AvatarCropDialog } from "@/components/AvatarCropDialog";
import { Kbd } from "@/components/ui/kbd";
import { clearToken, getToken } from "@/lib/auth";
import { isDemoMode, exitDemoMode } from "@/lib/demo";
import { apiFetch, apiFetchJson } from "@/lib/apiFetch";
import { signOut as signOutEverywhere } from "@/lib/signIn";
import { type FontChoice, DEFAULT_READING_FONT, DEFAULT_EDITING_FONT, DEFAULT_UI_FONT, resolveFontChoice, readFontPrefsCookie, writeFontPrefsCookie, applyFontVarsToRoot } from "@/lib/fonts";
import { type ThemeMode, resolveThemeMode, readThemePrefsCookie, writeThemePrefsCookie, applyThemeToRoot } from "@/lib/theme";
import {
  BookOpen,
  Settings,
  LogOut,
  UserRound,
  KeyRound,
  FolderOpen,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronsUpDown,
  FileText,
  SlidersHorizontal,
  Check,
  Network,
  Search,
  Mail,
  Image,
  Plus,
  Upload,
  Building2,
  Menu,
  PanelLeftOpen,
  LayoutGrid,
  PanelLeftClose,
} from "lucide-react";
import { readRecentItems, onRecentItemsUpdated, RECENT_DISPLAY_LIMIT, type RecentItem } from "@/lib/recentDocs";
import { SidebarPageTree, type TreeFile } from "@/components/SidebarPageTree";
import { FileTypeIcon } from "@/components/FileTypeIcon";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "@/components/ui/command";
import { UserAvatar } from "@/components/UserAvatar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ProjectSquareLogo } from "@/components/ProjectSquareLogo";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { PageLoading } from "@/components/PageLoading";
import { preloadWhenIdle } from "@/lib/lazyRoute";
import * as pages from "@/lazyPages";

// A row of GET /api/projects. doc_count / member_count are only present when
// the list was fetched with `?counts=1` (the dashboard cards).
export interface ProjectListItem {
  id: string;
  name: string;
  description: string | null;
  doc_count?: number;
  member_count?: number;
  role: string;
  published_at: string | null;
  changelog_mode: string;
  ai_enabled: number;
  ai_summarization_type: string;
  graph_enabled: number;
  is_favourite: number;
  is_hidden: number;
  features: number;
  logo_square_updated_at: string | null;
  organization_id: string | null;
  organization_name: string | null;
}
type Project = ProjectListItem;

// Orgs the current user can create a site under (admin+ only - the API gates
// site creation in an org at admin rank). Used to populate the New Site picker.
interface CreatableOrg {
  id: string;
  name: string;
  role: string;
}

interface Doc {
  id: string;
  title: string;
  display_title?: string | null;
  folder_id?: string | null;
  tags?: string | null;
  is_home?: number;
  sidebar_position?: number | null;
}

interface Folder {
  id: string;
  name: string;
  parent_id: string | null;
}

// Swap in a refetched list only when it differs, so an unchanged refresh keeps
// the old array identity (and memoised consumers don't recompute).
function keepIfSame<T>(prev: T[], next: T[]): T[] {
  return prev.length === next.length && JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
}

type Section = { id: "documents" | "graph"; label: string; icon: typeof FileText };

const DOCUMENTS_SECTION: Section = { id: "documents", label: "Documents", icon: FileText };
const GRAPH_SECTION: Section = { id: "graph", label: "Graph", icon: Network };

// App sidebar nav rows (File manager, Graph, Recently accessed, the overview
// Sites list) - 14px text on the ghost sm button's 32px row, matching the page
// tree's rows (SidebarPageTree ROW_CLASS) and the Search entry. Below md (the
// slide-over drawer) rows grow to 40px so they're comfortable touch targets.
const SIDEBAR_ROW_CLASS = "w-full justify-start text-sm font-normal max-md:h-10";
// Active vs idle tone for those rows (same as SidebarPageTree's rowTone):
// hover is a lighter tint than the active fill so the two never look alike.
const SIDEBAR_ACTIVE_CLASS = "bg-accent font-medium text-foreground";
const SIDEBAR_IDLE_CLASS = "text-muted-foreground hover:bg-accent/50 hover:text-foreground";

// Create-dialog submit buttons stay disabled until Name has text; same muted
// disabled look as the editor's Save so it reads as "not yet", not "broken".
const MUTED_DISABLED_CLASS = "disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100";

function RecentItemIcon({ item, className }: { item: RecentItem; className?: string }) {
  if (item.kind === "doc") return <FileText className={className} />;
  // Same classifier as the file manager / public tree, so e.g. a drawing gets
  // the pen icon everywhere (name-based detection needs the title).
  return <FileTypeIcon mimeType={item.mime ?? ""} name={item.title} className={className} />;
}

export interface BreadcrumbItem {
  id: string | null;
  name: string;
  /** Render as a link even when it's the last crumb (e.g. a doc in edit mode,
   *  whose own title continues the bar as an editable field). */
  forceLink?: boolean;
  onClick?: () => void;
  onDragOver?: (e: React.DragEvent) => void;
  onDragLeave?: () => void;
  onDrop?: (e: React.DragEvent) => void;
  isDropTarget?: boolean;
}

export interface DocsLayoutContext {
  updateDocTitle: (docId: string, title: string) => void;
  projectName: string;
  projectPublishedAt: string | null;
  changelogMode: string;
  myRole: string | null;
  aiEnabled: boolean;
  aiSummarizationType: string;
  projectFeatures: number;
  currentUser: { id: string; name: string; personalPlan: "free" | "ink"; personalPlanStyle: string | null; personalPresenceColor: string | null; personalCritSparkles: boolean; isAdmin: boolean } | null;
  // Lets nested routes (e.g. UserSettingsPage) push Ink cosmetic changes
  // back into the layout so the sidebar avatar updates without a reload.
  updateInkAppearance: (patch: { personalPlanStyle?: string | null; personalPresenceColor?: string | null; personalCritSparkles?: boolean }) => void;
  // Current resolved font choices + a setter so the settings page can apply
  // changes instantly (CSS variables on :root) without waiting for a refetch.
  readingFont: FontChoice;
  editingFont: FontChoice;
  uiFont: FontChoice;
  updateFontAppearance: (patch: { readingFont?: FontChoice; editingFont?: FontChoice; uiFont?: FontChoice }) => void;
  // Site theme (admin-only to change; gated by the custom-theming Flagship flag
  // + currentUser.isAdmin). Setter applies instantly via inline CSS vars on
  // <html> without waiting for a refetch.
  theme: ThemeMode;
  customColor: string | null;
  customThemingEnabled: boolean;
  updateTheme: (patch: { mode?: ThemeMode; customColor?: string | null }) => void;
  docs: { id: string; title: string; display_title?: string | null; folder_id?: string | null; tags?: string | null }[];
  folders: { id: string; name: string; parent_id: string | null }[];
  // Whether the site's list has arrived: until then an empty `docs`/`folders`
  // says nothing about what exists. Left out means loaded.
  docsLoaded?: boolean;
  foldersLoaded?: boolean;
  // The last docs request failed (only matters while `docsLoaded` is false).
  docsFailed?: boolean;
  addDoc: (doc: { id: string; title: string; display_title?: string | null; folder_id?: string | null; tags?: string | null }) => void;
  setBreadcrumbs: Dispatch<SetStateAction<BreadcrumbItem[]>>;
  // Right-aligned slot in the top bar (next to the breadcrumbs). A page can
  // portal a page-level action into it (e.g. a drawing's Save button) so the
  // action lives in the title bar instead of overlaying page content. Null
  // until the bar (and thus the slot node) has mounted.
  headerActionSlot: HTMLElement | null;
  openCreateSite: () => void;
  openCreateOrg: () => void;
  // The caller's site list (GET /api/projects), shared with DashboardPage so
  // the dashboard doesn't refetch what the sidebar already loaded. Fetched
  // with doc/member counts whenever the dashboard is entered.
  projects: ProjectListItem[];
  setProjects: Dispatch<SetStateAction<ProjectListItem[]>>;
}

function ProjectSwitcher({
  currentProject,
  projects,
  onSelect,
  onAllSites,
  onCreateSite,
}: {
  currentProject: Project;
  projects: Project[];
  onSelect: (id: string) => void;
  onAllSites: () => void;
  onCreateSite: () => void;
}) {
  const [open, setOpen] = useState(false);

  // Each site lands in exactly one group: Favourites, then one group per org,
  // then the ungrouped rest. Incoming order (favourites first, newest first -
  // set by the API + the fetch-time sort) is preserved within each group.
  const favourites = projects.filter(p => p.is_favourite);
  const rest = projects.filter(p => !p.is_favourite);
  const orgGroups = new Map<string, { name: string; sites: Project[] }>();
  const personal: Project[] = [];
  for (const p of rest) {
    if (p.organization_id && p.organization_name) {
      const group = orgGroups.get(p.organization_id) ?? { name: p.organization_name, sites: [] };
      group.sites.push(p);
      orgGroups.set(p.organization_id, group);
    } else {
      personal.push(p);
    }
  }

  function renderSite(p: Project) {
    const isCurrent = p.id === currentProject.id;
    return (
      <CommandItem
        key={p.id}
        value={p.id}
        keywords={p.organization_name ? [p.name, p.organization_name] : [p.name]}
        onSelect={() => {
          setOpen(false);
          if (!isCurrent) onSelect(p.id);
        }}
        className={cn(isCurrent && "font-medium")}
      >
        <ProjectSquareLogo projectId={p.id} logoSquareUpdatedAt={p.logo_square_updated_at} className="size-4" />
        <span className="flex-1 truncate">{p.name}</span>
        {isCurrent && <Check className="size-4 shrink-0 text-primary" />}
      </CommandItem>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button className="flex flex-1 min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-accent group">
          <ProjectSquareLogo
            projectId={currentProject.id}
            logoSquareUpdatedAt={currentProject.logo_square_updated_at}
            className="size-4"
          />
          <span className="flex-1 truncate font-semibold tracking-tight text-sm">{currentProject.name}</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-data-[state=open]:rotate-180" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" sideOffset={6} className="w-64 p-0">
        <Command
          // Site ids are random strings, so scoring against `value` would let a
          // query accidentally match an id. Match on keywords (name + org) only.
          filter={(_value, search, keywords) =>
            (keywords ?? []).join(" ").toLowerCase().includes(search.toLowerCase()) ? 1 : 0
          }
        >
          <CommandInput placeholder="Search sites…" autoFocus />
          <CommandList>
            <CommandEmpty>No sites found.</CommandEmpty>
            {favourites.length > 0 && (
              <CommandGroup heading="Pinned">{favourites.map(renderSite)}</CommandGroup>
            )}
            {[...orgGroups.entries()].map(([orgId, group]) => (
              <CommandGroup key={orgId} heading={group.name}>{group.sites.map(renderSite)}</CommandGroup>
            ))}
            {personal.length > 0 && (
              <CommandGroup heading={favourites.length > 0 || orgGroups.size > 0 ? "Other sites" : "Sites"}>
                {personal.map(renderSite)}
              </CommandGroup>
            )}
            <CommandSeparator />
            <CommandGroup>
              <CommandItem
                value="all-sites"
                keywords={["all sites", "dashboard"]}
                onSelect={() => { setOpen(false); onAllSites(); }}
              >
                <LayoutGrid className="size-4" />
                All sites
              </CommandItem>
              <CommandItem
                value="new-site"
                keywords={["new site", "create site"]}
                onSelect={() => { setOpen(false); onCreateSite(); }}
              >
                <Plus className="size-4" />
                New site
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

// Everything reachable from inside the app. The graph page is small: its large
// drawing library stays separate (see LazyGraphView).
const LIKELY_NEXT_PAGES = [
  pages.DashboardPage,
  pages.ProjectPage,
  pages.DocPage,
  pages.FilePage,
  pages.SiteSettingsPage,
  pages.GraphPage,
  pages.UserSettingsPage,
  pages.UserProfilePage,
  pages.HandleProfilePage,
  pages.TagPage,
  pages.OrgPage,
  pages.OrgSettingsPage,
  pages.PendingInvitesPage,
];

// While the next page's code loads, React hides the page being left but not the
// actions it portalled into the top bar, so tell the layout to hide those.
function RouteLoading({ onLoading }: { onLoading: (loading: boolean) => void }) {
  useLayoutEffect(() => {
    onLoading(true);
    return () => onLoading(false);
  }, [onLoading]);
  return <PageLoading className="h-full" />;
}

export function DocsLayout() {
  useEffect(() => preloadWhenIdle(LIKELY_NEXT_PAGES), []);
  const [routeLoading, setRouteLoading] = useState(false);

  const [sidebarOpen, setSidebarOpen] = useState(() => window.innerWidth >= 768);

  useSwipeGesture({
    onSwipeLeft: () => setSidebarOpen(false),
    onSwipeRight: () => setSidebarOpen(true),
  });

  // Escape closes the sidebar when it's open as a mobile overlay (the backdrop
  // is the only other way to dismiss it on mobile). On desktop the sidebar is
  // an in-flow column, so only act below the md breakpoint.
  useEffect(() => {
    if (!sidebarOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && window.innerWidth < 768) {
        setSidebarOpen(false);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sidebarOpen]);

  const [projects, setProjects] = useState<Project[]>([]);
  // True once the site list has been answered (or failed), so a site missing
  // from it is really missing and not just still loading.
  const [projectsReady, setProjectsReady] = useState(false);
  // The open site when the list can't describe it - see the effect below.
  const [unlistedProject, setUnlistedProject] = useState<Project | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [docsLoaded, setDocsLoaded] = useState(false);
  const [foldersLoaded, setFoldersLoaded] = useState(false);
  const [docsFailed, setDocsFailed] = useState(false);
  // Sidebar page tree only (not part of the outlet context).
  const [files, setFiles] = useState<TreeFile[]>([]);
  const [breadcrumbs, setBreadcrumbs] = useState<BreadcrumbItem[]>([]);
  // DOM node of the top-bar action slot, exposed via context so a page can
  // portal an action (e.g. drawing Save) into the title bar.
  const [headerActionEl, setHeaderActionEl] = useState<HTMLDivElement | null>(null);

  // site creation
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Org placement - "" = personal (no org). Populated lazily when the dialog opens.
  const [siteOrgId, setSiteOrgId] = useState("");
  const [creatableOrgs, setCreatableOrgs] = useState<CreatableOrg[]>([]);
  // Optional branding picked before the site exists; uploaded after creation.
  // Square arrives pre-cropped to a 512×512 WebP blob from AvatarCropDialog.
  const [squareBlob, setSquareBlob] = useState<Blob | null>(null);
  const [squarePreviewUrl, setSquarePreviewUrl] = useState<string | null>(null);
  const [wideFile, setWideFile] = useState<File | null>(null);
  const [widePreviewUrl, setWidePreviewUrl] = useState<string | null>(null);
  const [squareCropFile, setSquareCropFile] = useState<File | null>(null);
  const squareInputRef = useRef<HTMLInputElement>(null);
  const wideInputRef = useRef<HTMLInputElement>(null);

  // org creation
  const [creatingOrg, setCreatingOrg] = useState(false);
  const [orgName, setOrgName] = useState("");
  const [orgError, setOrgError] = useState<string | null>(null);
  const [orgSaving, setOrgSaving] = useState(false);
  // True when the org dialog was opened from the New Site "Owner" picker - on
  // success we return to the still-open site dialog with the new org selected
  // instead of navigating away to the org page.
  const [orgFromSite, setOrgFromSite] = useState(false);

  // current user
  const [userName, setUserName] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [personalPlan, setPersonalPlan] = useState<"free" | "ink">("free");
  const [personalPlanStyle, setPersonalPlanStyle] = useState<string | null>(null);
  const [personalPresenceColor, setPersonalPresenceColor] = useState<string | null>(null);
  const [personalCritSparkles, setPersonalCritSparkles] = useState<boolean>(true);
  // Seed from the cookie (written on every prior change) so we render with the
  // user's choice immediately instead of flashing the default while /api/me is
  // in flight. /api/me overrides if it disagrees - the cookie is best-effort,
  // the server row is authoritative.
  const [readingFont, setReadingFont] = useState<FontChoice>(() => readFontPrefsCookie().readingFont);
  const [editingFont, setEditingFont] = useState<FontChoice>(() => readFontPrefsCookie().editingFont);
  const [uiFont, setUiFont] = useState<FontChoice>(() => readFontPrefsCookie().uiFont);
  const [isAdmin, setIsAdmin] = useState(false);
  const [customThemingEnabled, setCustomThemingEnabled] = useState(false);
  // True only when the email-verification Flagship flag is on for this user
  // AND their email is unverified - drives the "verify your email" banner.
  // Same cookie-seed-then-/api/me-override pattern as the fonts above.
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => readThemePrefsCookie().mode);
  const [themeCustomColor, setThemeCustomColor] = useState<string | null>(() => readThemePrefsCookie().customColor);

  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    if (!getToken()) {
      navigate("/login", { replace: true, state: { from: location.pathname } });
    }
  }, [navigate, location.pathname]);
  const projectMatch = useMatch("/projects/:projectId/*");
  const projectId = projectMatch?.params.projectId ?? null;
  const listedProject = projectId ? projects.find(p => p.id === projectId) ?? null : null;
  const currentProject = listedProject?.role || unlistedProject?.id !== projectId ? listedProject : unlistedProject;
  // Hidden sites are kept out of every sidebar list (the inverse of favourites),
  // but the one you're actively viewing stays listed so the switcher can mark it.
  const visibleProjects = projects.filter(p => !p.is_hidden || p.id === projectId);

  // Recently accessed docs/files for the current project. Re-read on route
  // change AND when DocPage / FilePage push a new entry - pushes happen
  // after the fetch resolves, so they land later than the pathname change.
  // The open doc/file is left out: it's already highlighted in the page tree,
  // and dropping it keeps the list from reshuffling on every navigation.
  const [recentItems, setRecentItems] = useState<RecentItem[]>([]);
  const openItemMatch = useMatch("/projects/:projectId/:kind/:itemId");
  const openItemKey = openItemMatch && (openItemMatch.params.kind === "docs" || openItemMatch.params.kind === "files")
    ? `${openItemMatch.params.kind === "docs" ? "doc" : "file"}:${openItemMatch.params.itemId}`
    : null;
  const visibleRecentItems = recentItems
    .filter(item => `${item.kind}:${item.id}` !== openItemKey)
    .slice(0, RECENT_DISPLAY_LIMIT);
  useEffect(() => {
    setRecentItems(projectId ? readRecentItems(projectId, RECENT_DISPLAY_LIMIT + 1) : []);
  }, [projectId, location.pathname]);
  useEffect(() => {
    if (!projectId) return;
    return onRecentItemsUpdated(updatedProjectId => {
      if (updatedProjectId === projectId) setRecentItems(readRecentItems(projectId, RECENT_DISPLAY_LIMIT + 1));
    });
  }, [projectId]);

  // full-text search palette (in-site) / site switcher (dashboard)
  const [searchOpen, setSearchOpen] = useState(false);
  const openSearch = useCallback(() => setSearchOpen(true), []);
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // The editor's Mod-k keymap (link dialog) calls preventDefault but the
      // event still bubbles to window - don't double-fire the search palette.
      if (e.defaultPrevented) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        openSearch();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openSearch]);

  useEffect(() => {
    if (!getToken()) return;
    apiFetchJson<{ name: string; userId: string; email?: string | null; personalPlan: "free" | "ink"; personalPlanStyle: string | null; personalPresenceColor: string | null; personalCritSparkles: boolean; readingFont: string | null; editingFont: string | null; uiFont: string | null; isAdmin: boolean; themeMode: string | null; themeCustomColor: string | null; customThemingEnabled: boolean }>("/api/me")
      .then(result => {
        if (result.ok && result.data) {
          setUserName(result.data.name);
          setUserId(result.data.userId);
          setUserEmail(typeof result.data.email === "string" && result.data.email ? result.data.email : null);
          setPersonalPlan(result.data.personalPlan ?? "free");
          setPersonalPlanStyle(result.data.personalPlanStyle ?? null);
          setPersonalPresenceColor(result.data.personalPresenceColor ?? null);
          setPersonalCritSparkles(result.data.personalCritSparkles ?? true);
          setReadingFont(resolveFontChoice(result.data.readingFont, DEFAULT_READING_FONT));
          setEditingFont(resolveFontChoice(result.data.editingFont, DEFAULT_EDITING_FONT));
          setUiFont(resolveFontChoice(result.data.uiFont, DEFAULT_UI_FONT));
          setIsAdmin(result.data.isAdmin ?? false);
          setCustomThemingEnabled(result.data.customThemingEnabled ?? false);
          setThemeMode(resolveThemeMode(result.data.themeMode));
          setThemeCustomColor(result.data.themeCustomColor ?? null);
        }
      })
      .catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync the resolved font stacks to CSS variables on :root and persist the
  // pair in a cookie so unauthenticated/published-doc pages can apply the
  // user's choice without an /api/me round-trip. wysiwyg/styles.css reads
  // --reading-font on .cm-wysiwyg--reading .cm-content and --editing-font on
  // the not-reading variant. No cleanup that removes the vars - we want them
  // to persist across route changes (PublicDocPage doesn't re-set them).
  useEffect(() => {
    const prefs = { readingFont, editingFont, uiFont };
    applyFontVarsToRoot(prefs);
    writeFontPrefsCookie(prefs);
  }, [readingFont, editingFont, uiFont]);

  // Same pattern for the theme: sync the .dark class + inline CSS vars and
  // persist the cookie so the next pre-/api/me boot applies it without a flash.
  useEffect(() => {
    const prefs = { mode: themeMode, customColor: themeCustomColor };
    applyThemeToRoot(prefs);
    writeThemePrefsCookie(prefs);
  }, [themeMode, themeCustomColor]);

  // Site list: loaded once on boot, and again (with the dashboard-only doc /
  // member counts) every time the dashboard is entered - DashboardPage reads
  // it from the outlet context instead of fetching its own copy. Leaving the
  // dashboard doesn't refetch. The sequence number drops a slower, older
  // response that would otherwise overwrite a newer one.
  const onDashboard = useMatch("/dashboard") !== null;
  const projectsLoaded = useRef(false);
  const projectsFetchSeq = useRef(0);
  useEffect(() => {
    if (!getToken()) return;
    if (projectsLoaded.current && !onDashboard) return;
    projectsLoaded.current = true;
    const seq = ++projectsFetchSeq.current;
    apiFetchJson<Project[]>(onDashboard ? "/api/projects?counts=1" : "/api/projects")
      .then(result => {
        if (seq !== projectsFetchSeq.current) return;
        // 401/403 redirects to /login are handled inside apiFetch; the page is
        // unloading by the time we get here, so just ignore those statuses.
        if (result.ok && result.data) setProjects([...result.data].sort((a, b) => b.is_favourite - a.is_favourite));
        setProjectsReady(true);
      })
      .catch(() => setProjectsReady(true));
  }, [onDashboard]);

  // Site docs/folders (outlet context + sidebar page tree) and files (tree
  // only). Loaded when the site changes, then refreshed on every navigation
  // within it, when the window regains focus, and on notifySiteTreeChanged()
  // so the tree picks up creates/renames/moves/deletes. Refreshes keep the
  // previous data on screen (no flicker) and keep the previous array identity
  // when nothing changed, so consumers memoised on `docs`/`folders` (DocPage's
  // editor context) don't churn. The sequence number drops stale responses.
  const treeRefresh = useSiteTreeRefresh();
  const treeProjectRef = useRef<string | null>(null);

  // The list holds only sites the user is a direct member of, as of its last
  // load. A site reached through an organization, or joined or created since,
  // is asked for on its own: without its role every page treats the user as a
  // viewer. It stays out of `projects`, which is "Your Sites". A failed request
  // is tried again on the next navigation or refresh.
  const needsProject = projectsReady && projectId !== null && !currentProject?.role;
  useEffect(() => {
    if (!needsProject || !getToken()) return;
    let stale = false;
    apiFetchJson<Project>(`/api/projects/${projectId}`)
      .then(result => { if (!stale && result.ok && result.data) setUnlistedProject(result.data); })
      .catch(() => {});
    return () => { stale = true; };
  }, [needsProject, projectId, location.pathname, treeRefresh]);

  const treeFetchSeq = useRef(0);
  const isLimitedViewer = currentProject?.role === "limited";
  useEffect(() => {
    if (!projectId) {
      treeProjectRef.current = null;
      setDocs([]); setFolders([]); setFiles([]);
      setDocsLoaded(false); setFoldersLoaded(false); setDocsFailed(false);
      return;
    }
    if (!getToken()) return;
    if (treeProjectRef.current !== projectId) {
      treeProjectRef.current = projectId;
      setDocs([]); setFolders([]); setFiles([]);
      setDocsLoaded(false); setFoldersLoaded(false); setDocsFailed(false);
    }
    const seq = ++treeFetchSeq.current;
    const current = () => seq === treeFetchSeq.current;
    apiFetchJson<Doc[]>(`/api/docs?projectId=${projectId}`)
      .then(result => {
        // apiFetch already triggered window.location.replace - don't fight it
        // by also calling React Router navigate.
        if (result.redirected || !current()) return;
        if (result.status === 403 || result.status === 404) {
          navigate("/dashboard", { replace: true });
          return;
        }
        const next = result.ok ? result.data : undefined;
        if (next) {
          setDocs(prev => keepIfSame(prev, next));
          setDocsLoaded(true);
        }
        setDocsFailed(!next);
      })
      .catch(() => { if (current()) setDocsFailed(true); });
    apiFetchJson<Folder[]>(`/api/folders?projectId=${projectId}&all=1`)
      .then(result => {
        const next = result.ok ? result.data : undefined;
        if (!current() || !next) return;
        setFolders(prev => keepIfSame(prev, next));
        setFoldersLoaded(true);
      })
      .catch(() => {});
    // Limited viewers can't list files (403) - don't ask. Until the site row
    // (and so the role) has loaded we do ask; a 403 just leaves the tree
    // without files.
    if (isLimitedViewer) {
      setFiles([]);
    } else {
      apiFetchJson<TreeFile[]>(`/api/files?projectId=${projectId}`)
        .then(result => {
          const next = result.ok ? result.data : undefined;
          if (current() && next) setFiles(prev => keepIfSame(prev, next));
        })
        .catch(() => {});
    }
  }, [navigate, projectId, location.pathname, treeRefresh, isLimitedViewer]); // eslint-disable-line react-hooks/exhaustive-deps

  // Lazily load the orgs the user can place a new site under, the first time
  // the dialog opens. The API only lets admin+ create sites in an org, so we
  // filter to that here and skip the picker entirely when there are none.
  const [orgsLoaded, setOrgsLoaded] = useState(false);
  useEffect(() => {
    if (!creating || orgsLoaded) return;
    setOrgsLoaded(true);
    apiFetchJson<CreatableOrg[]>("/api/organizations")
      .then(result => {
        if (result.ok && result.data) {
          setCreatableOrgs(result.data.filter(o => o.role === "owner" || o.role === "admin"));
        }
      })
      .catch(() => {});
  }, [creating, orgsLoaded]);

  function resetCreateForm() {
    setCreating(false);
    setError(null);
    setName("");
    setDescription("");
    setSiteOrgId("");
    setSquareBlob(null);
    setWideFile(null);
    setSquareCropFile(null);
    setSquarePreviewUrl(prev => { if (prev) URL.revokeObjectURL(prev); return null; });
    setWidePreviewUrl(prev => { if (prev) URL.revokeObjectURL(prev); return null; });
  }

  // Picked-file validation shared by both variants - mirrors the server's allow-list.
  function validateLogoFile(file: File): string | null {
    const allowed = ["image/jpeg", "image/png", "image/webp", "image/gif"];
    if (!allowed.includes(file.type)) return "Invalid file type. Allowed: JPEG, PNG, WebP, GIF.";
    if (file.size > 2 * 1024 * 1024) return "File too large. Maximum size is 2MB.";
    return null;
  }

  // Upload one branding variant to a freshly-created site. Returns the updated
  // project row (so the caller can pick up logo_*_updated_at) or null on failure.
  async function uploadSiteLogo(id: string, variant: "square" | "wide", file: File | Blob, filename: string): Promise<Partial<Project> | null> {
    try {
      const form = new FormData();
      // NB: `File` is shadowed by the lucide-react icon import above, so reach
      // the DOM constructor via globalThis.
      form.append("file", file instanceof globalThis.File ? file : new globalThis.File([file], filename, { type: file.type || "image/webp" }));
      const res = await apiFetch(`/api/projects/${id}/logo/${variant}`, { method: "POST", body: form });
      if (!res.ok) return null;
      const json = await res.json() as { ok: boolean; data?: Partial<Project> };
      return json.ok ? json.data ?? null : null;
    } catch {
      return null;
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const result = await apiFetchJson<Project>("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, description: description || undefined, organizationId: siteOrgId || undefined }),
      });
      if (!result.ok || !result.data) {
        setError(result.error ?? "Failed to create site.");
        return;
      }
      // Site exists now - upload any optional branding to its id, then merge the
      // returned logo timestamps so the sidebar icon shows up immediately.
      const newId = result.data.id;
      let created: Project = result.data;
      if (squareBlob) {
        const updated = await uploadSiteLogo(newId, "square", squareBlob, "logo-square.webp");
        if (updated) created = { ...created, ...updated };
      }
      if (wideFile) {
        const updated = await uploadSiteLogo(newId, "wide", wideFile, wideFile.name);
        if (updated) created = { ...created, ...updated };
      }
      setProjects(prev => [created, ...prev]);
      resetCreateForm();
      navigate(`/projects/${newId}`);
    } catch {
      setError("Could not connect to the server.");
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateOrg(e: React.FormEvent) {
    e.preventDefault();
    setOrgSaving(true);
    setOrgError(null);
    try {
      const result = await apiFetchJson<{ id: string }>("/api/organizations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: orgName }),
      });
      if (result.ok && result.data) {
        const newOrg = { id: result.data.id, name: orgName, role: "owner" };
        setCreatingOrg(false);
        setOrgName("");
        if (orgFromSite) {
          // Came from the New Site picker - keep that dialog open, add the org
          // to the list and select it, rather than navigating to the org page.
          setOrgFromSite(false);
          setCreatableOrgs(prev => [...prev, newOrg]);
          setSiteOrgId(newOrg.id);
        } else {
          navigate(`/orgs/${newOrg.id}`);
        }
      } else {
        setOrgError(result.error ?? "Failed to create organization.");
      }
    } catch {
      setOrgError("Could not connect to the server.");
    } finally {
      setOrgSaving(false);
    }
  }

  function updateDocTitle(docId: string, title: string) {
    setDocs(prev => prev.map(d => d.id === docId ? { ...d, title } : d));
  }

  function addDoc(doc: { id: string; title: string; folder_id?: string | null }) {
    setDocs(prev => prev.some(d => d.id === doc.id) ? prev : [...prev, doc]);
  }

  const outletContext: DocsLayoutContext = {
    updateDocTitle,
    projectName: currentProject?.name ?? "",
    projectPublishedAt: currentProject?.published_at ?? null,
    changelogMode: currentProject?.changelog_mode ?? "off",
    myRole: currentProject?.role ?? null,
    aiEnabled: !!(currentProject?.ai_enabled),
    aiSummarizationType: currentProject?.ai_summarization_type ?? "manual",
    projectFeatures: currentProject?.features ?? 0,
    currentUser: userId && userName ? { id: userId, name: userName, personalPlan, personalPlanStyle, personalPresenceColor, personalCritSparkles, isAdmin } : null,
    updateInkAppearance: (patch) => {
      if ("personalPlanStyle" in patch) setPersonalPlanStyle(patch.personalPlanStyle ?? null);
      if ("personalPresenceColor" in patch) setPersonalPresenceColor(patch.personalPresenceColor ?? null);
      if ("personalCritSparkles" in patch && patch.personalCritSparkles !== undefined) setPersonalCritSparkles(patch.personalCritSparkles);
    },
    readingFont,
    editingFont,
    uiFont,
    updateFontAppearance: (patch) => {
      if (patch.readingFont) setReadingFont(patch.readingFont);
      if (patch.editingFont) setEditingFont(patch.editingFont);
      if (patch.uiFont) setUiFont(patch.uiFont);
    },
    theme: themeMode,
    customColor: themeCustomColor,
    customThemingEnabled,
    updateTheme: (patch) => {
      if (patch.mode !== undefined) setThemeMode(patch.mode);
      if (patch.customColor !== undefined) setThemeCustomColor(patch.customColor);
    },
    docs,
    folders,
    docsLoaded,
    foldersLoaded,
    docsFailed,
    addDoc,
    setBreadcrumbs,
    headerActionSlot: headerActionEl,
    openCreateSite: () => setCreating(true),
    openCreateOrg: () => setCreatingOrg(true),
    projects,
    setProjects,
  };

  // Shared by the project and overview sidebars so the palette entry looks
  // identical in both.
  const searchEntry = (
    <button
      onClick={openSearch}
      className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "w-full justify-between text-sm font-normal text-muted-foreground max-md:h-10")}
    >
      <span className="flex items-center gap-1.5">
        <Search className="h-3.5 w-3.5 shrink-0" />
        Search
      </span>
      <Kbd className="hidden sm:inline-flex">
        {/Mac|iPhone|iPad|iPod/.test(navigator.userAgent) ? "⌘K" : "Ctrl+K"}
      </Kbd>
    </button>
  );

  // Pages that don't publish their own breadcrumbs still get a titled top bar,
  // so every app route shares the same header (and the sidebar's header rule
  // lines up with something on the right).
  // Revokes the Annex session and signs out of auth.cubityfir.st too
  // (lib/signIn.ts); the local token is cleared regardless.
  const signOut = signOutEverywhere;

  const fallbackCrumbs = ((): BreadcrumbItem[] => {
    const path = location.pathname;
    if (path === "/dashboard") return [{ id: null, name: "Home" }];
    if (path === "/settings") return [{ id: null, name: "Account settings" }];
    if (path === "/invites/pending") return [{ id: null, name: "Invites" }];
    if (/^\/u\//.test(path)) return [{ id: null, name: "Profile" }];
    const siteSettings = path.match(/^\/projects\/([^/]+)\/settings$/);
    if (siteSettings && currentProject) {
      return [
        { id: null, name: currentProject.name, onClick: () => navigate(`/projects/${siteSettings[1]}`) },
        { id: "settings", name: "Settings" },
      ];
    }
    return [];
  })();
  const displayCrumbs = breadcrumbs.length > 0 ? breadcrumbs : fallbackCrumbs;

  return (
    <div className="relative flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      {isDemoMode() && (
        // One line at every width: phones get the short form so the banner
        // doesn't eat three lines of a 390px screen above the top bar.
        <div className="z-30 flex shrink-0 items-center justify-center gap-3 border-b border-amber-500/20 bg-amber-500/[0.07] px-4 py-1.5 text-center text-xs font-medium text-amber-700 dark:text-amber-200/90">
          <span className="min-w-0">
            <span className="hidden sm:inline">You&rsquo;re exploring a demo. Changes stay in this tab and are lost when you reload.</span>
            <span className="sm:hidden">Demo: changes aren&rsquo;t saved.</span>
          </span>
          <button
            type="button"
            onClick={() => {
              exitDemoMode();
              // Full reload so the demo fetch patch and in-memory data are dropped.
              window.location.replace("/");
            }}
            className="shrink-0 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-xs transition-colors hover:bg-amber-500/20 max-sm:py-1"
          >
            Exit demo
          </button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
      {/* Backdrop - mobile only: closes sidebar when tapping the content area */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/50 backdrop-blur-[1px] md:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <aside className={cn(
        "group/sidebar z-40 md:z-20 flex flex-col shrink-0 border-r border-border bg-sidebar w-[min(20rem,85vw)] md:shadow-none",
        // Mobile: fixed overlay that slides in over the content (doesn't push it wider),
        // up to 320px / 85vw so the site switcher keeps a readable name.
        // The drop shadow only exists while open - parked off-canvas it would
        // bleed ~30px onto the page's left edge.
        "fixed inset-y-0 left-0 transition-transform duration-200",
        sidebarOpen ? "translate-x-0 shadow-2xl shadow-black/40" : "-translate-x-full",
        // Desktop: static-flow column (relative, so it keeps its place in the row
        // and anchors the toggle button) whose width collapses instead of translating.
        "md:relative md:inset-auto md:translate-x-0 md:transition-[width] md:duration-200",
        sidebarOpen ? "md:w-64" : "md:w-0 md:border-r-0",
      )}>
        {/* Inner wrapper - clips content on desktop when collapsed; toggle button lives outside so it stays visible */}
        <div className={cn("flex flex-col flex-1 min-h-0 w-[min(20rem,85vw)] md:w-64 overflow-hidden transition-[width] duration-200", !sidebarOpen && "md:w-0")}>
        {/* Logo / Site header */}
        <div className="flex h-14 items-center gap-2 px-4 border-b border-border">
          {projectId && currentProject ? (
            <>
              <button
                onClick={() => navigate("/dashboard")}
                className="shrink-0 rounded-md p-2 sm:p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                title="All sites"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <ProjectSwitcher
                currentProject={currentProject}
                projects={visibleProjects}
                onSelect={id => navigate(`/projects/${id}`)}
                onAllSites={() => navigate("/dashboard")}
                onCreateSite={() => setCreating(true)}
              />
              <NavLink
                to={`/projects/${projectId}/settings`}
                className={({ isActive }) =>
                  `shrink-0 rounded-md p-2 sm:p-1 transition-colors hover:bg-accent hover:text-foreground ${
                    isActive ? "bg-accent text-foreground" : "text-muted-foreground"
                  }`
                }
                title="Site settings"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
              </NavLink>
            </>
          ) : (
            <button
              onClick={() => navigate("/dashboard")}
              className="flex items-center cursor-pointer"
              aria-label="Go to dashboard"
            >
              {/* Wordmark artwork is black. dark:invert flips it white only
                  when the effective theme is dark - .dark now tracks the true
                  polarity, incl. custom-dark (see applyThemeToRoot). */}
              <img src="/annexwordmark.svg" alt="Annex" className="h-5 w-auto dark:invert" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close navigation"
            className="ml-auto -mr-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:hidden"
          >
            <PanelLeftClose className="h-5 w-5" />
          </button>
        </div>

        {projectId ? (
          /* ── Project sidebar ── */
          <ScrollArea className="flex-1 px-2 py-3 app-sidebar-scroller">
            {/* Sections */}
            <nav className="flex flex-col gap-0.5">
              {searchEntry}
              <NavLink
                to={`/projects/${projectId}`}
                end
                className={({ isActive }) =>
                  cn(
                    buttonVariants({ variant: "ghost", size: "sm" }),
                    SIDEBAR_ROW_CLASS,
                    // Folder views are still the File manager - keep it lit.
                    isActive || location.pathname.startsWith(`/projects/${projectId}/folders/`) ? SIDEBAR_ACTIVE_CLASS : SIDEBAR_IDLE_CLASS,
                  )
                }
              >
                <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                File manager
              </NavLink>
              {currentProject?.graph_enabled ? (
                <NavLink
                  to={`/projects/${projectId}/graph`}
                  className={({ isActive }) =>
                    cn(buttonVariants({ variant: "ghost", size: "sm" }), SIDEBAR_ROW_CLASS, isActive ? SIDEBAR_ACTIVE_CLASS : SIDEBAR_IDLE_CLASS)
                  }
                  title="Graph"
                >
                  <Network className="h-3.5 w-3.5 shrink-0" />
                  Graph
                </NavLink>
              ) : null}
            </nav>

            <SidebarPageTree key={projectId} projectId={projectId} docs={docs} folders={folders} files={files} />

            {visibleRecentItems.length > 0 && (
              <div className="mt-4">
                <p className="px-2 pb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  Recent
                </p>
                <nav className="flex flex-col gap-0.5">
                  {visibleRecentItems.map(item => (
                    <NavLink
                      key={`${item.kind}:${item.id}`}
                      to={item.kind === "doc"
                        ? `/projects/${projectId}/docs/${item.id}`
                        : `/projects/${projectId}/files/${item.id}`}
                      className={({ isActive }) =>
                        cn(buttonVariants({ variant: "ghost", size: "sm" }), SIDEBAR_ROW_CLASS, isActive ? SIDEBAR_ACTIVE_CLASS : SIDEBAR_IDLE_CLASS)
                      }
                      title={item.title}
                    >
                      <RecentItemIcon item={item} className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{item.title}</span>
                    </NavLink>
                  ))}
                </nav>
              </div>
            )}
          </ScrollArea>
        ) : (
          /* ── Overview sidebar ── */
          <ScrollArea className="flex-1 px-2 py-3 app-sidebar-scroller">
            <nav className="flex flex-col gap-0.5">
              {searchEntry}
              {/* Home-level destinations, so Home / Invites / Profile pages
                  always have a lit row marking where you are (the wordmark
                  link alone gives no current-location cue). */}
              <NavLink
                to="/dashboard"
                className={({ isActive }) => cn(buttonVariants({ variant: "ghost", size: "sm" }), SIDEBAR_ROW_CLASS, isActive ? SIDEBAR_ACTIVE_CLASS : SIDEBAR_IDLE_CLASS)}
              >
                <LayoutGrid className="h-3.5 w-3.5 shrink-0" />
                Home
              </NavLink>
              <NavLink
                to="/invites/pending"
                className={({ isActive }) => cn(buttonVariants({ variant: "ghost", size: "sm" }), SIDEBAR_ROW_CLASS, isActive ? SIDEBAR_ACTIVE_CLASS : SIDEBAR_IDLE_CLASS)}
              >
                <Mail className="h-3.5 w-3.5 shrink-0" />
                Invites
              </NavLink>
              {visibleProjects.length > 0 && (
                <p className="mt-3 px-2 pb-0.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Sites</p>
              )}
              {visibleProjects.map(p => (
                <Button
                  key={p.id}
                  variant="ghost"
                  size="sm"
                  className={cn(SIDEBAR_ROW_CLASS, "gap-2 text-muted-foreground hover:text-foreground")}
                  onClick={() => navigate(`/projects/${p.id}`)}
                  title={p.name}
                >
                  <ProjectSquareLogo projectId={p.id} logoSquareUpdatedAt={p.logo_square_updated_at} className="h-4 w-4" />
                  <span className="truncate">{p.name}</span>
                </Button>
              ))}
            </nav>
          </ScrollArea>
        )}

        <Separator />

        {/* Footer - fixed height so the divider doesn't jump when the
            role sub-line appears inside a site. */}
        <div className="flex h-16 items-center p-2">
          <div className="flex w-full items-center gap-2 px-2 py-1.5">
            {userId && userName ? (
              // Own-account menu: a small popover anchored above the user row
              // (the full profile card modal is for viewing other people).
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  // Name starts with the visible text (WCAG 2.5.3 label in name).
                  aria-label={`${userName}, account menu`}
                  title={userName}
                  className="flex flex-1 min-w-0 items-center gap-2 rounded-md -mx-1 px-1 py-1 ring-offset-background transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  <UserAvatar userId={userId} name={userName} className="size-8 shrink-0 text-xs" personalPlan={personalPlan} personalPlanStyle={personalPlanStyle} />
                  <span className="flex min-w-0 flex-1 flex-col text-left leading-tight">
                    <span className="truncate text-sm font-medium">{userName}</span>
                    {currentProject && (
                      <span className="truncate text-xs capitalize text-muted-foreground">{currentProject.role ?? "owner"}</span>
                    )}
                  </span>
                  {/* Says "this opens a menu" - without it the row reads as a
                      static label. */}
                  <ChevronsUpDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                </button>
                </DropdownMenuTrigger>
                {/* sideOffset clears the footer's top divider: the trigger
                    sits ~13px below it, so 16 leaves a ~3px gap above the rule. */}
                <DropdownMenuContent side="top" align="start" sideOffset={16} collisionPadding={12} className="w-[232px] [&_svg]:size-4 [&_svg]:text-muted-foreground">
                  <div className="flex items-center gap-2.5 px-2 py-2">
                    <UserAvatar userId={userId} name={userName} className="size-9 shrink-0 text-sm" personalPlan={personalPlan} personalPlanStyle={personalPlanStyle} />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{userName}</p>
                      {userEmail
                        ? <p className="truncate text-xs text-muted-foreground" title={userEmail}>{userEmail}</p>
                        : currentProject && <p className="truncate text-xs capitalize text-muted-foreground">{currentProject.role ?? "owner"} of {currentProject.name}</p>}
                    </div>
                  </div>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => navigate(`/u/${userId}`)}>
                    <UserRound /> View your public profile
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => navigate("/settings")}>
                    <Settings /> Account settings
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => navigate("/settings#security")}>
                    <KeyRound /> Security &amp; sessions
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => { void signOut(); }}>
                    <LogOut /> Sign out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <>
                <div className="size-7 shrink-0 rounded-full bg-muted" />
                <span className="flex-1 truncate text-sm font-medium">-</span>
              </>
            )}
            {/* Account settings and Sign out live in the profile menu above,
                so the footer is just the account row (no duplicate icons). */}
          </div>
        </div>
        </div>
        <button
          onClick={() => setSidebarOpen(v => !v)}
          aria-label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
          className={cn(
            "absolute top-1/2 -translate-y-1/2 -right-3 z-10 hidden md:flex h-10 w-3 items-center justify-center rounded-r-full border border-l-0 border-border bg-sidebar text-muted-foreground hover:bg-accent hover:text-foreground transition-[color,background-color,opacity] before:absolute before:inset-y-0 before:-right-3 before:left-0 before:content-['']",
            // While open, the tab only appears when the sidebar is hovered or
            // the tab is focused; collapsed, it stays visible as the way back.
            sidebarOpen && "md:opacity-0 md:group-hover/sidebar:opacity-100 md:hover:opacity-100 md:focus-visible:opacity-100",
          )}
        >
          <ChevronLeft className={cn("h-2.5 w-2.5 transition-transform duration-200", !sidebarOpen && "rotate-180")} />
        </button>
      </aside>

      {/* Main content - full-width and static; the sidebar overlays it on mobile */}

      {/* data-app-main: a docked side panel (e.g. the Markdown reference)
          reserves its width here so it never covers the page - see the
          html[data-side-panel] rule in index.css. */}
      <main data-app-main className="flex flex-1 flex-col overflow-hidden min-w-0">
        {/* Top bar: holds the mobile menu opener and the breadcrumbs. Rendered on
            mobile whenever the sidebar is closed (so the opener sits in the bar
            instead of floating over content); on desktop only when there are
            crumbs. The opener itself is md:hidden. */}
        {(displayCrumbs.length > 0 || !sidebarOpen) && (
          <div className={cn(
            "shrink-0 flex h-14 items-center gap-1 overflow-x-auto whitespace-nowrap px-2 sm:px-6 border-b border-border bg-background text-sm [-ms-overflow-style:none] [scrollbar-width:none]",
            displayCrumbs.length === 0 && sidebarOpen && "md:hidden",
          )}>
            {!sidebarOpen && (
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                aria-label="Open navigation menu"
                title="Show sidebar"
                // Desktop: the collapsed sidebar's only other way back is the
                // 12px edge tab, so the bar carries a real 32px opener too.
                className="shrink-0 mr-1 flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:-ml-2 md:mr-2 md:h-8 md:w-8"
              >
                <Menu className="h-5 w-5 md:hidden" />
                <PanelLeftOpen className="hidden h-4 w-4 md:block" />
              </button>
            )}
            {/* Phones show only the final crumb (the current page/doc title,
                truncated) so the bar keeps room for page actions and Search;
                the full trail is in the sidebar tree. */}
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center">
              <ol className="flex min-w-0 items-center gap-1">
                {displayCrumbs.map((crumb, i) => {
                  const isFinal = i === displayCrumbs.length - 1;
                  const isLast = isFinal && !crumb.forceLink;
                  const clickable = !isLast && !!crumb.onClick;
                  return (
                    <li key={i} className={cn("flex items-center gap-1", isFinal ? "min-w-0 md:shrink-0" : "hidden shrink-0 md:flex")}>
                      {i > 0 && <ChevronRight className="hidden h-3.5 w-3.5 text-muted-foreground/50 shrink-0 md:block" aria-hidden="true" />}
                      {clickable ? (
                        <button
                          type="button"
                          title={crumb.name}
                          onClick={crumb.onClick}
                          onDragOver={crumb.onDragOver}
                          onDragLeave={crumb.onDragLeave}
                          onDrop={crumb.onDrop}
                          className={`min-w-0 max-w-[55vw] sm:max-w-none truncate px-1.5 py-0.5 rounded transition-colors text-muted-foreground cursor-pointer hover:text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${crumb.isDropTarget ? "bg-primary/15 text-primary ring-1 ring-primary/40" : ""}`}
                        >
                          {crumb.name}
                        </button>
                      ) : (
                        <span
                          title={crumb.name}
                          aria-current={isLast ? "page" : undefined}
                          className={`min-w-0 max-w-[55vw] sm:max-w-none truncate px-1.5 py-0.5 rounded transition-colors ${
                            isLast ? "text-foreground font-medium" : "text-muted-foreground"
                          } ${crumb.isDropTarget ? "bg-primary/15 text-primary ring-1 ring-primary/40" : ""}`}
                          onDragOver={crumb.onDragOver}
                          onDragLeave={crumb.onDragLeave}
                          onDrop={crumb.onDrop}
                        >
                          {crumb.name}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ol>
            </nav>
            {/* Action slot: fills the rest of the bar (pages portal right-aligned
                actions or, while editing a doc, its title field + actions). */}
            <div ref={setHeaderActionEl} className={cn("ml-auto flex min-w-0 flex-1 items-center justify-end gap-2 bg-background pl-2", routeLoading && "invisible")} />
            {/* Phones: search without opening the drawer (desktop has the
                sidebar search row and Ctrl/⌘K). */}
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label="Search"
              className="md:hidden ml-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Search className="h-5 w-5" />
            </button>
          </div>
        )}
        <div className="flex-1 overflow-y-auto overscroll-contain min-h-0 app-main-scroller">
          {/* A broken page keeps the sidebar and top bar around it. */}
          <ErrorBoundary resetKey={location.pathname}>
            <Suspense fallback={<RouteLoading onLoading={setRouteLoading} />}>
              <Outlet context={outletContext} />
            </Suspense>
          </ErrorBoundary>
        </div>
      </main>
      </div>
      <SearchPalette
        open={searchOpen}
        onOpenChange={setSearchOpen}
        projectId={projectId ?? null}
        role={currentProject?.role ?? null}
        sites={visibleProjects}
        onCreateSite={() => setCreating(true)}
        onCreateOrg={() => setCreatingOrg(true)}
      />
      <Dialog open={creating} onOpenChange={open => { if (!open) resetCreateForm(); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>New site</DialogTitle>
            <DialogDescription>You can change any of this later in Site settings.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreate} className="flex flex-col gap-5 py-1">
            <div className="flex flex-col gap-2">
              <Label htmlFor="site-name">Name</Label>
              <Input
                id="site-name"
                placeholder="My Docs"
                value={name}
                onChange={e => setName(e.target.value)}
                required
                autoFocus
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="site-description">Description <span className="text-muted-foreground font-normal">(optional)</span></Label>
              <Textarea
                id="site-description"
                placeholder="A short description of this site…"
                value={description}
                onChange={e => setDescription(e.target.value)}
                rows={3}
                className="resize-none"
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="site-org">Owner</Label>
              <Select
                value={siteOrgId || "personal"}
                onValueChange={v => {
                  if (v === "__new_org__") { setOrgFromSite(true); setCreatingOrg(true); return; }
                  setSiteOrgId(v === "personal" ? "" : v);
                }}
              >
                <SelectTrigger id="site-org">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="personal">
                    <span className="flex items-center gap-2"><UserRound className="size-3.5 text-muted-foreground" /> Personal</span>
                  </SelectItem>
                  {creatableOrgs.map(org => (
                    <SelectItem key={org.id} value={org.id}>
                      <span className="flex items-center gap-2"><Building2 className="size-3.5 text-muted-foreground" /> {org.name}</span>
                    </SelectItem>
                  ))}
                  <SelectSeparator />
                  <SelectItem value="__new_org__" className="text-primary focus:text-primary">
                    <span className="flex items-center gap-2"><Plus className="size-3.5" /> New org</span>
                  </SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                {siteOrgId ? "Org members inherit access to this site." : "A personal site you own directly."}
              </p>
            </div>
            <div className="flex flex-col gap-2">
              <Label>Branding <span className="text-muted-foreground font-normal">(optional)</span></Label>
              {/* One tile per row: side by side the captions wrapped unevenly
                  and the two upload actions fell on different baselines. */}
              <div className="grid gap-2">
                {/* Square icon - cropped to 512×512 via AvatarCropDialog. */}
                <div className="flex items-center gap-3 rounded-lg border border-border p-3">
                  {/* Fixed 80px slot (the wordmark tile's width) so both rows'
                      captions start on the same edge; the square sits centred. */}
                  <div className="flex w-20 shrink-0 justify-center">
                    <button
                      type="button"
                      onClick={() => squareInputRef.current?.click()}
                      aria-label="Upload square icon"
                      className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md border border-dashed border-border bg-muted/40 transition-colors hover:border-foreground/30"
                    >
                      {squarePreviewUrl
                        ? <img src={squarePreviewUrl} alt="" className="size-full object-cover" />
                        : <Image className="size-5 text-muted-foreground" />}
                    </button>
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <p className="text-sm font-medium">Square icon</p>
                    <p className="text-xs text-muted-foreground">Sidebar and profile cards</p>
                  </div>
                  <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => squareInputRef.current?.click()}>
                    {squareBlob ? "Change" : "Upload"}
                  </Button>
                  <input
                    ref={squareInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="hidden"
                    onChange={e => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      const err = validateLogoFile(file);
                      if (err) { setError(err); return; }
                      setError(null);
                      setSquareCropFile(file);
                    }}
                  />
                </div>
                {/* Wide wordmark - native aspect, no crop. */}
                <div className="flex items-center gap-3 rounded-lg border border-border p-3">
                  <button
                    type="button"
                    onClick={() => wideInputRef.current?.click()}
                    aria-label="Upload wordmark"
                    className="flex h-12 w-20 shrink-0 items-center justify-center overflow-hidden rounded-md border border-dashed border-border bg-muted/40 transition-colors hover:border-foreground/30"
                  >
                    {widePreviewUrl
                      ? <img src={widePreviewUrl} alt="" className="max-h-full max-w-full object-contain" />
                      : <Image className="size-5 text-muted-foreground" />}
                  </button>
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <p className="text-sm font-medium">Wordmark</p>
                    <p className="text-xs text-muted-foreground">Site header</p>
                  </div>
                  <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => wideInputRef.current?.click()}>
                    {wideFile ? "Change" : "Upload"}
                  </Button>
                  <input
                    ref={wideInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    className="hidden"
                    onChange={e => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      const err = validateLogoFile(file);
                      if (err) { setError(err); return; }
                      setError(null);
                      setWideFile(file);
                      setWidePreviewUrl(prev => { if (prev) URL.revokeObjectURL(prev); return URL.createObjectURL(file); });
                      if (wideInputRef.current) wideInputRef.current.value = "";
                    }}
                  />
                </div>
              </div>
            </div>
            {error && <p className="text-sm text-destructive">{error}</p>}
            <DialogFooter className="pt-1">
              <DialogClose asChild>
                <Button type="button" variant="outline" disabled={saving}>
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" disabled={saving || !name.trim()} className={MUTED_DISABLED_CLASS}>
                {saving ? "Creating…" : "Create site"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {squareCropFile && (
        <AvatarCropDialog
          file={squareCropFile}
          shape="square"
          onClose={() => { setSquareCropFile(null); if (squareInputRef.current) squareInputRef.current.value = ""; }}
          onApply={async blob => {
            setSquareBlob(blob);
            setSquarePreviewUrl(prev => { if (prev) URL.revokeObjectURL(prev); return URL.createObjectURL(blob); });
            setSquareCropFile(null);
            if (squareInputRef.current) squareInputRef.current.value = "";
          }}
        />
      )}
      <Dialog open={creatingOrg} onOpenChange={open => { if (!open) { setCreatingOrg(false); setOrgError(null); setOrgName(""); setOrgFromSite(false); } }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>New organization</DialogTitle>
            <DialogDescription>Group sites so members&rsquo; roles apply to all of them.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateOrg} className="flex flex-col gap-5 py-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor="org-name">Name</Label>
              <Input
                id="org-name"
                placeholder="My Organization"
                value={orgName}
                onChange={e => setOrgName(e.target.value)}
                required
                autoFocus
              />
            </div>
            {orgError && <p className="text-sm text-destructive">{orgError}</p>}
            <DialogFooter className="pt-2">
              <DialogClose asChild>
                <Button type="button" variant="outline" disabled={orgSaving}>
                  Cancel
                </Button>
              </DialogClose>
              <Button type="submit" disabled={orgSaving || !orgName.trim()} className={MUTED_DISABLED_CLASS}>
                {orgSaving ? "Creating…" : "Create organization"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
