import { useState, useEffect } from "react";
import { useParams, useNavigate, useOutletContext } from "react-router-dom";
import { BookOpen, Building2, Globe, Plus, Settings, Users, Lock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogClose, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { IconTile } from "@/components/ui/icon-tile";
import { PageHeader } from "@/components/ui/page-header";
import { apiFetchJson } from "@/lib/apiFetch";
import { RoleBadge } from "@/components/RoleBadge";
import { CARD_GRID, PAGE_PADDING, WIDE_CONTAINER } from "@/lib/pageContainer";
import type { DocsLayoutContext } from "@/layouts/DocsLayout";

type Role = "viewer" | "editor" | "admin" | "owner";

interface OrgDetail {
  id: string;
  name: string;
  role: Role;
}

interface OrgSite {
  id: string;
  name: string;
  description: string | null;
  published_at: string | null;
  doc_count: number;
  member_count: number;
}

export function OrgPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const navigate = useNavigate();
  const [org, setOrg] = useState<OrgDetail | null>(null);
  // Null until they arrive.
  const [sites, setSites] = useState<OrgSite[] | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  // create-site-in-org dialog
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!orgId) return;
    apiFetchJson<OrgDetail>(`/api/organizations/${orgId}`)
      .then(result => {
        if (result.redirected) return;
        if (result.status === 404 || result.status === 403) { setNotFound(true); return; }
        if (result.ok && result.data) setOrg(result.data);
        else setLoadFailed(true);
      })
      .catch(() => setLoadFailed(true));
    apiFetchJson<OrgSite[]>(`/api/organizations/${orgId}/projects`)
      .then(result => {
        if (result.redirected) return;
        if (result.ok && result.data) setSites(result.data);
        else setLoadFailed(true);
      })
      .catch(() => setLoadFailed(true));
  }, [orgId]);

  const canManage = org !== null && (org.role === "admin" || org.role === "owner");

  // Same titled top bar as every other app route (Home › <org>), replacing
  // the page's own "All sites" back link. Optional so the page still renders
  // outside DocsLayout (tests).
  const setBreadcrumbs = useOutletContext<DocsLayoutContext | undefined>()?.setBreadcrumbs;
  useEffect(() => {
    if (!setBreadcrumbs) return;
    setBreadcrumbs([
      { id: null, name: "Home", onClick: () => navigate("/dashboard") },
      { id: orgId ?? null, name: org?.name ?? "Organization" },
    ]);
    return () => setBreadcrumbs([]);
  }, [setBreadcrumbs, navigate, orgId, org?.name]);

  async function handleCreateSite(e: React.FormEvent) {
    e.preventDefault();
    if (!orgId) return;
    setSaving(true);
    setError(null);
    try {
      const result = await apiFetchJson<{ id: string }>("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, organizationId: orgId }),
      });
      if (result.ok && result.data) {
        navigate(`/projects/${result.data.id}`);
      } else {
        setError(result.status === 0 ? "Could not connect to the server." : "Failed to create site.");
      }
    } catch {
      setError("Could not connect to the server.");
    } finally {
      setSaving(false);
    }
  }

  if (notFound || loadFailed) {
    return (
      <div className={PAGE_PADDING}>
        <div className={WIDE_CONTAINER}>
          <EmptyState
            icon={Building2}
            titleAs="h1"
            title={notFound ? "Organization not found" : "Couldn’t load this organization"}
            hint={notFound ? "It may have been deleted, or you don't have access to it." : "Reload the page to try again."}
            action={<Button variant="outline" size="sm" onClick={() => navigate("/dashboard")}>Back to your sites</Button>}
          />
        </div>
      </div>
    );
  }

  return (
    <div className={PAGE_PADDING}>
    <div className={WIDE_CONTAINER}>

      <PageHeader
        leading={<IconTile size="lg"><Building2 aria-hidden /></IconTile>}
        title={org?.name ?? "…"}
        badge={org && <RoleBadge role={org.role} />}
        description="Sites in this organization"
        actions={canManage && (
          <>
            <Button variant="outline" size="sm" className="gap-1.5" onClick={() => navigate(`/orgs/${orgId}/settings`)}>
              <Settings className="h-4 w-4" /> Settings
            </Button>
            <Button size="sm" className="gap-1.5" onClick={() => setCreating(true)}>
              <Plus className="h-4 w-4" /> New site
            </Button>
          </>
        )}
      />

      {!sites ? null : sites.length === 0 ? (
        <EmptyState
          icon={BookOpen}
          title="No sites in this organization yet"
          hint={canManage
            ? "Create a new site here, or attach an existing one from Settings."
            : "Sites added to this organization will show up here."}
        />
      ) : (
        <>
        <h2 className="sr-only">Sites in this organization</h2>
        <div className="@container">
        <div className={CARD_GRID}>
          {sites.map(site => (
            <Card
              key={site.id}
              role="button"
              tabIndex={0}
              onClick={() => navigate(`/projects/${site.id}`)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  navigate(`/projects/${site.id}`);
                }
              }}
              interactive
              className="group flex flex-col"
            >
              <CardHeader className="flex-row items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <IconTile><BookOpen aria-hidden /></IconTile>
                  <CardTitle className="truncate">{site.name}</CardTitle>
                </div>
                <Badge variant="outline" className="shrink-0 font-normal text-muted-foreground">
                  {site.doc_count} {site.doc_count === 1 ? "doc" : "docs"}
                </Badge>
              </CardHeader>
              <CardContent className="flex-1">
                {site.description && (
                  <p className="text-sm text-muted-foreground line-clamp-2">{site.description}</p>
                )}
              </CardContent>
              <CardFooter className="gap-3">
                {site.published_at ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="-ml-2 h-9 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
                    onClick={(e) => { e.stopPropagation(); navigate(`/s/${site.id}`); }}
                  >
                    <Globe className="size-4" /> View public site
                  </Button>
                ) : (
                  <span className="-ml-2 flex h-9 items-center gap-1.5 px-2 text-xs text-muted-foreground">
                    <Lock className="size-4" /> Private
                  </span>
                )}
                <div className="ml-auto flex items-center gap-1 text-muted-foreground">
                  <Users className="size-4" aria-hidden />
                  <span className="text-xs" aria-label={`${site.member_count} ${site.member_count === 1 ? "member" : "members"}`}>{site.member_count}</span>
                </div>
              </CardFooter>
            </Card>
          ))}
        </div>
        </div>
        </>
      )}

      <Dialog open={creating} onOpenChange={open => { if (!open) { setCreating(false); setError(null); setName(""); } }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>New site in {org?.name}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleCreateSite}>
            <DialogBody>
            <div className="flex flex-col gap-2">
              <Label htmlFor="org-site-name">Name</Label>
              <Input
                id="org-site-name"
                placeholder="My Docs"
                value={name}
                onChange={e => setName(e.target.value)}
                required
                autoFocus
              />
            </div>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            </DialogBody>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="outline" disabled={saving}>Cancel</Button>
              </DialogClose>
              <Button type="submit" disabled={saving}>{saving ? "Creating…" : "Create site"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
    </div>
  );
}
