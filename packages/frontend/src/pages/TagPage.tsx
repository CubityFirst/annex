import { useEffect, useState } from "react";
import { useParams, useNavigate, useOutletContext } from "react-router-dom";
import { FileText, Tag } from "lucide-react";
import type { DocsLayoutContext } from "@/layouts/DocsLayout";
import { folderPathLabel, formatRelativeTime } from "@/lib/fileManager";
import { apiFetchJson } from "@/lib/apiFetch";
import { getToken } from "@/lib/auth";
import { PAGE_PADDING, READING_CONTAINER } from "@/lib/pageContainer";

/** The colour a site's graph tag-colour rules give `tag` (the first matching
 *  rule wins, as in the graph), or null when no rule names it. */
function resolveTagColor(rawRules: string | null | undefined, tag: string): string | null {
  if (!rawRules) return null;
  try {
    const rules = JSON.parse(rawRules) as unknown;
    if (!Array.isArray(rules)) return null;
    for (const rule of rules as { tag?: unknown; color?: unknown }[]) {
      if (rule && rule.tag === tag && typeof rule.color === "string" && rule.color) return rule.color;
    }
  } catch {
    /* malformed rules: no colour */
  }
  return null;
}

/** Fetches the site's graph tag-colour rules and resolves `tag` against them. */
function useTagColor(projectId: string | undefined, tag: string): string | null {
  const [color, setColor] = useState<string | null>(null);
  useEffect(() => {
    setColor(null);
    if (!projectId || !tag || !getToken()) return;
    let cancelled = false;
    apiFetchJson<{ graph_tag_colors?: string | null }>(`/api/projects/${projectId}`)
      .then(json => {
        if (!cancelled && json.ok) setColor(resolveTagColor(json.data?.graph_tag_colors, tag));
      })
      .catch(() => { /* no chip; the plain tag icon stays */ });
    return () => { cancelled = true; };
  }, [projectId, tag]);
  return color;
}

export function TagPage() {
  const { projectId, tag } = useParams<{ projectId: string; tag: string }>();
  const navigate = useNavigate();
  const { docs, folders, docsLoaded = true, docsFailed, projectName, setBreadcrumbs } = useOutletContext<DocsLayoutContext>();

  const decodedTag = tag ? decodeURIComponent(tag) : "";
  const tagColor = useTagColor(projectId, decodedTag);

  const matchingDocs = docs.filter(doc => {
    if (!doc.tags) return false;
    try {
      const tags = JSON.parse(doc.tags) as string[];
      return tags.includes(decodedTag);
    } catch {
      return false;
    }
  });

  useEffect(() => {
    setBreadcrumbs([
      ...(projectName ? [{ id: null, name: projectName, onClick: () => navigate(`/projects/${projectId}`) }] : []),
      { id: null, name: "Tags" },
      { id: null, name: decodedTag },
    ]);
    return () => setBreadcrumbs([]);
  }, [decodedTag, projectId, projectName, navigate, setBreadcrumbs]);

  if (!projectId || !tag) return null;

  // The doc's reading column (lib/pageContainer: 44rem, on the doc column's
  // left edge at every width), so the header doesn't shift when you click a
  // tag from a doc.
  return (
    <div className={PAGE_PADDING}>
      <div data-testid="tag-column" className={READING_CONTAINER}>
      <div className="mb-6">
        <div className="flex items-center gap-2.5">
          <Tag className="size-5 shrink-0 text-muted-foreground" aria-hidden />
          <h1 className="min-w-0 truncate text-[1.75rem] font-semibold leading-tight tracking-tight">{decodedTag}</h1>
          {tagColor && (
            // The tag's graph colour (Site settings → Graph view → Tag colours).
            <span
              data-testid="tag-color-chip"
              role="img"
              aria-label="Tag colour"
              title="Tag colour"
              className="size-3 shrink-0 rounded-full ring-1 ring-inset ring-foreground/15"
              style={{ backgroundColor: tagColor }}
            />
          )}
        </div>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {docsLoaded ? (
            <>
              {matchingDocs.length} {matchingDocs.length === 1 ? "document" : "documents"} tagged{" "}
              <span className="font-medium text-foreground">{decodedTag}</span>
            </>
          ) : docsFailed ? "Couldn't load documents. Reload the page to try again." : "Loading documents…"}
        </p>
      </div>

      {!docsLoaded ? null : matchingDocs.length === 0 ? (
        <div className="flex flex-col items-center rounded-lg border border-dashed border-border px-6 py-10 text-center">
          <Tag className="mb-2 size-5 text-muted-foreground" aria-hidden />
          <p className="text-sm font-medium">No documents found with this tag.</p>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Add <span className="font-mono">tags: [{decodedTag}]</span> to a document&apos;s frontmatter to list it here.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {matchingDocs.map(doc => {
            const folder = folders.find(f => f.id === doc.folder_id);
            const folderPath = folder && folderPathLabel(folders, folder);
            return (
              <li key={doc.id}>
                <button
                  type="button"
                  onClick={() => navigate(`/projects/${projectId}/docs/${doc.id}`)}
                  className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                >
                  <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-foreground">
                      {doc.display_title ?? doc.title}
                    </p>
                    {folderPath && (
                      <p className="truncate text-xs text-muted-foreground">{folderPath}</p>
                    )}
                  </div>
                  {doc.updated_at && (
                    <time
                      dateTime={doc.updated_at}
                      title={new Date(doc.updated_at).toLocaleString()}
                      className="shrink-0 text-xs tabular-nums text-muted-foreground"
                    >
                      {formatRelativeTime(doc.updated_at)}
                    </time>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      </div>
    </div>
  );
}
