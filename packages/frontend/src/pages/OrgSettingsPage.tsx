import { memo, useCallback, useState, useEffect } from "react";
import { useParams, useNavigate, useOutletContext } from "react-router-dom";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { RolePermissions } from "@/components/RoleBadge";
import { MemberRow } from "@/components/settings/MemberRow";
import { InlineSaveControls, SavedIndicator, useSavedFlash } from "@/components/InlineSaveControls";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiFetchJson } from "@/lib/apiFetch";
import type { DocsLayoutContext } from "@/layouts/DocsLayout";
import {
  DESTRUCTIVE_OUTLINE_BUTTON,
  DangerRow,
  SettingsEmptyRow,
  SettingsSectionHeader,
  SettingsShell,
  type SettingsGroupDef,
  type SettingsSectionDef,
} from "@/components/settings/SettingsShell";
import { ROLE_LABELS } from "@/lib/roleStyles";
import { Globe } from "lucide-react";

type Role = "viewer" | "editor" | "admin" | "owner";

const ROLE_DESCRIPTIONS: Record<Role, string> = {
  viewer: "Can read every site in the organization",
  editor: "Can create and edit docs across the org's sites",
  admin: "Can manage org members and attach/detach sites",
  owner: "Full control, including deleting the organization",
};

const ASSIGNABLE_ROLES: Role[] = ["viewer", "editor", "admin"];
const ADMIN_ASSIGNABLE_ROLES = ASSIGNABLE_ROLES.filter(r => r !== "admin");

const ORG_SETTINGS_GROUPS: SettingsGroupDef[] = [
  { id: "org", label: "Organization" },
  { id: "people", label: "People" },
  { id: "sites", label: "Sites" },
  { id: "danger", label: "Danger zone" },
];

interface OrgDetail {
  id: string;
  name: string;
  role: Role;
}

interface OrgMember {
  id: string;
  userId: string;
  email: string;
  name: string;
  role: Role;
  accepted: boolean;
  personalPlan?: "free" | "ink";
  personalPlanStyle?: string | null;
}

interface OrgSite {
  id: string;
  name: string;
}

interface OwnedSite {
  id: string;
  name: string;
  role: string;
  organization_id: string | null;
}

/** One attached site. Memoised, like MemberRow, so that typing in any of the
 *  page's fields doesn't redraw every row: keep `onDetach` stable. */
const SiteRow = memo(function SiteRow({ site, detaching, onDetach }: {
  site: OrgSite;
  detaching: boolean;
  onDetach: (site: OrgSite) => void;
}) {
  const navigate = useNavigate();
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-3">
      <button
        type="button"
        onClick={() => navigate(`/projects/${site.id}`)}
        className="truncate text-sm font-medium hover:underline"
      >
        {site.name}
      </button>
      <ConfirmDialog
        trigger={
          <Button
            variant="ghost"
            size="sm"
            className="h-9 sm:h-8 px-2.5 text-muted-foreground hover:text-destructive"
            disabled={detaching}
          >
            {detaching ? "Detaching…" : "Detach"}
          </Button>
        }
        title={`Detach ${site.name}?`}
        description="Members of the organization will lose the access they had to this site through it. Direct site members are unaffected."
        confirmLabel="Detach"
        variant="destructive"
        onConfirm={() => onDetach(site)}
      />
    </div>
  );
});

export function OrgSettingsPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { currentUser } = useOutletContext<DocsLayoutContext>();

  const [org, setOrg] = useState<OrgDetail | null>(null);
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [sites, setSites] = useState<OrgSite[]>([]);
  const [attachable, setAttachable] = useState<OwnedSite[]>([]);
  const [notFound, setNotFound] = useState(false);
  const [loadError, setLoadError] = useState(false);
  // Lists that couldn't be loaded, so they don't pass for empty ones.
  const [failedLists, setFailedLists] = useState({ sites: false, members: false, attachable: false });
  const noteFailed = (list: keyof typeof failedLists) => setFailedLists(prev => ({ ...prev, [list]: true }));

  const [nameDraft, setNameDraft] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [nameSaved, flashNameSaved] = useSavedFlash();

  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<Role>("viewer");
  const [inviting, setInviting] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const [attachId, setAttachId] = useState<string>("");
  const [attaching, setAttaching] = useState(false);
  const [detachingId, setDetachingId] = useState<string | null>(null);

  const myRole = org?.role ?? null;
  const isOwner = myRole === "owner";
  const isAdmin = myRole === "admin" || myRole === "owner";
  // Admins can hand out every role below their own.
  const assignableRoles = isOwner ? ASSIGNABLE_ROLES : ADMIN_ASSIGNABLE_ROLES;

  useEffect(() => {
    if (!orgId) return;
    apiFetchJson<OrgDetail>(`/api/organizations/${orgId}`)
      .then(result => {
        if (result.redirected) return;
        if (result.status === 404 || result.status === 403) { setNotFound(true); return; }
        if (result.ok && result.data) { setOrg(result.data); setNameDraft(result.data.name); }
        else setLoadError(true);
      })
      .catch(() => { setLoadError(true); });
    apiFetchJson<OrgSite[]>(`/api/organizations/${orgId}/projects`)
      .then(result => { if (result.ok && result.data) setSites(result.data); else noteFailed("sites"); })
      .catch(() => noteFailed("sites"));
  }, [orgId]);

  // Admin-only data (member list + attachable sites). Loaded once we know the role.
  useEffect(() => {
    if (!orgId || !isAdmin) return;
    apiFetchJson<OrgMember[]>(`/api/organizations/${orgId}/members`)
      .then(result => { if (result.ok && result.data) setMembers(result.data); else noteFailed("members"); })
      .catch(() => noteFailed("members"));
    apiFetchJson<OwnedSite[]>("/api/projects")
      .then(result => {
        if (result.ok && result.data) {
          setAttachable(result.data.filter(p => p.role === "owner" && p.organization_id == null));
        } else {
          noteFailed("attachable");
        }
      })
      .catch(() => noteFailed("attachable"));
  }, [orgId, isAdmin]);

  async function handleRename(e: React.FormEvent) {
    e.preventDefault();
    if (!orgId || !nameDraft.trim()) return;
    setSavingName(true);
    try {
      const result = await apiFetchJson<OrgDetail>(`/api/organizations/${orgId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: nameDraft.trim() }),
      });
      if (result.ok && result.data) {
        setOrg(prev => prev ? { ...prev, name: result.data!.name } : prev);
        setNameDraft(result.data.name);
        flashNameSaved();
      } else {
        toast({ title: "Failed to rename.", variant: "destructive" });
      }
    } finally {
      setSavingName(false);
    }
  }

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!orgId || !inviteEmail) return;
    setInviting(true);
    setInviteError(null);
    const result = await apiFetchJson<OrgMember>(`/api/organizations/${orgId}/members`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: inviteEmail, role: inviteRole }),
    });
    if (result.ok && result.data) {
      setMembers(prev => [...prev, result.data!]);
      setInviteEmail("");
      toast({ title: `Invite sent to ${result.data.email}.` });
    } else {
      setInviteError(result.error ?? "Failed to add member.");
    }
    setInviting(false);
  }

  const handleRoleChange = useCallback(async (member: OrgMember, newRole: Role) => {
    if (!orgId) return;
    const result = await apiFetchJson<OrgMember>(`/api/organizations/${orgId}/members/${member.userId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: newRole }),
    });
    if (result.ok && result.data) {
      setMembers(prev => prev.map(m => m.userId === member.userId ? { ...m, role: newRole } : m));
      toast({ title: `${member.name}'s role updated to ${ROLE_LABELS[newRole]}.` });
    } else {
      toast({ title: "Failed to update role.", variant: "destructive" });
    }
  }, [orgId, toast]);

  const handleRemove = useCallback(async (member: OrgMember) => {
    if (!orgId) return;
    setRemovingId(member.userId);
    const result = await apiFetchJson(`/api/organizations/${orgId}/members/${member.userId}`, { method: "DELETE" });
    if (result.ok) {
      setMembers(prev => prev.filter(m => m.userId !== member.userId));
      toast({ title: member.accepted ? `${member.name} removed.` : `Invite to ${member.email} canceled.` });
    } else {
      toast({ title: "Failed to remove member.", variant: "destructive" });
    }
    setRemovingId(null);
  }, [orgId, toast]);

  async function handleAttach() {
    if (!orgId || !attachId) return;
    setAttaching(true);
    const result = await apiFetchJson(`/api/organizations/${orgId}/projects/${attachId}/attach`, { method: "POST" });
    if (result.ok) {
      const site = attachable.find(s => s.id === attachId);
      if (site) setSites(prev => [...prev, { id: site.id, name: site.name }]);
      setAttachable(prev => prev.filter(s => s.id !== attachId));
      setAttachId("");
      toast({ title: "Site attached to organization." });
    } else {
      toast({ title: result.status === 409 ? "That site is already in another organization." : "Failed to attach site.", variant: "destructive" });
    }
    setAttaching(false);
  }

  const handleDetach = useCallback(async (site: OrgSite) => {
    if (!orgId) return;
    setDetachingId(site.id);
    const result = await apiFetchJson(`/api/organizations/${orgId}/projects/${site.id}/attach`, { method: "DELETE" });
    if (result.ok) {
      setSites(prev => prev.filter(s => s.id !== site.id));
      toast({ title: `${site.name} detached.` });
    } else {
      toast({ title: "Failed to detach site.", variant: "destructive" });
    }
    setDetachingId(null);
  }, [orgId, toast]);

  async function handleDelete() {
    if (!orgId) return;
    const result = await apiFetchJson(`/api/organizations/${orgId}`, { method: "DELETE" });
    if (result.ok) {
      navigate("/dashboard");
    } else {
      toast({ title: "Failed to delete organization.", variant: "destructive" });
    }
  }

  async function handleLeave() {
    if (!orgId || !currentUser) return;
    const result = await apiFetchJson(`/api/organizations/${orgId}/members/${currentUser.id}`, { method: "DELETE" });
    if (result.ok) {
      navigate("/dashboard");
    } else {
      toast({ title: "Failed to leave organization.", variant: "destructive" });
    }
  }

  if (notFound || loadError) {
    return (
      <div className="px-8 py-10">
        <p className="text-sm text-muted-foreground">
          {notFound
            ? "Organization not found, or you don't have access."
            : "Could not load this organization. Check your connection and try again."}
        </p>
        <Button variant="outline" size="sm" className="mt-4" onClick={() => navigate("/dashboard")}>Back to dashboard</Button>
      </div>
    );
  }

  const settingsSections: SettingsSectionDef[] = [
    { id: "general", label: "General", group: "org" },
    { id: "members", label: "Members", group: "people", visible: isAdmin },
    { id: "sites", label: "Sites", group: "sites", visible: isAdmin },
    { id: "danger", label: "Danger zone", group: "danger", danger: true },
  ];

  return (
    <SettingsShell
      title="Organization settings"
      description={org ? org.name : undefined}
      groups={ORG_SETTINGS_GROUPS}
      sections={settingsSections}
    >
      <div>
        {/* General */}
        <div id="general" className="flex flex-col gap-4">
          <SettingsSectionHeader title="General" description="The organization's name." />
          <form className="flex flex-col gap-2" onSubmit={handleRename}>
            <div className="flex items-center gap-2">
              <Label htmlFor="org-name">Name</Label>
              <SavedIndicator show={nameSaved} />
            </div>
            <div className="flex items-center">
              <InlineSaveControls
                changed={isAdmin && !!org && nameDraft !== org.name}
                saving={savingName}
                onReset={() => setNameDraft(org?.name ?? "")}
                saveDisabled={!nameDraft.trim() || nameDraft.trim() === org?.name}
                resetLabel="Reset name"
                saveLabel="Save name"
              >
                <Input
                  id="org-name"
                  value={nameDraft}
                  onChange={e => setNameDraft(e.target.value)}
                  disabled={!isAdmin}
                  required
                />
              </InlineSaveControls>
            </div>
          </form>
        </div>

        {/* Members */}
        {isAdmin && (
          <>
            <Separator className="my-10" />
            <div id="members" className="flex flex-col gap-6">
              <div className="flex flex-col gap-4">
              <SettingsSectionHeader title="Members" description="Members of this organization get their role on every site in it." />

              {/* Member list */}
              {failedLists.members ? (
                <p role="alert" className="text-sm text-muted-foreground">Couldn’t load the members. Reload the page to try again.</p>
              ) : (
                <div className="panel-list flex flex-col">
                  {members.map(member => (
                    <MemberRow
                      key={member.userId}
                      member={member}
                      isMe={member.userId === currentUser?.id}
                      myRole={myRole}
                      assignableRoles={assignableRoles}
                      removing={removingId === member.userId}
                      onRoleChange={handleRoleChange}
                      onRemove={handleRemove}
                    />
                  ))}
                </div>
              )}
              </div>

              {/* Invite */}
              <div className="flex flex-col gap-2">
              <form onSubmit={handleInvite} className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex flex-1 flex-col gap-1.5">
                  <Label htmlFor="invite-email">Invite by email</Label>
                  <Input
                    id="invite-email"
                    type="email"
                    placeholder="teammate@example.com"
                    value={inviteEmail}
                    onChange={e => setInviteEmail(e.target.value)}
                    required
                  />
                </div>
                <div className="flex flex-col gap-2">
                  <Label>Role</Label>
                  <Select value={inviteRole} onValueChange={v => setInviteRole(v as Role)}>
                    <SelectTrigger className="w-32" aria-label="Role"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {assignableRoles.map(role => (
                        <SelectItem key={role} value={role}>{ROLE_LABELS[role]}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <Button type="submit" disabled={inviting}>{inviting ? "Inviting…" : "Invite"}</Button>
              </form>
              {inviteError && <p role="alert" className="text-sm text-destructive">{inviteError}</p>}
              <RolePermissions descriptions={ROLE_DESCRIPTIONS} />
              </div>
            </div>
          </>
        )}

        {/* Sites */}
        {isAdmin && (
          <>
            <Separator className="my-10" />
            <div id="sites" className="flex flex-col gap-6">
              <div className="flex flex-col gap-4">
              <SettingsSectionHeader
                title="Sites"
                description="Sites in this organization. Attaching a site you own grants every org member their role on it."
              />

              {/* Attach */}
              <div className="flex flex-col gap-2">
                <Label>Attach a site you own</Label>
                <div className="flex gap-2">
                  <Select value={attachId} onValueChange={setAttachId}>
                    <SelectTrigger className="flex-1" aria-label="Attach a site you own">
                      <SelectValue placeholder={attachable.length ? "Choose a site…" : failedLists.attachable ? "Couldn’t load your sites" : "No eligible sites"} />
                    </SelectTrigger>
                    <SelectContent>
                      {attachable.map(s => (
                        <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button variant="outline" onClick={handleAttach} disabled={!attachId || attaching}>
                    {attaching ? "Attaching…" : "Attach"}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Only sites you own that aren't already in an organization can be attached.
                </p>
              </div>
              </div>

              {/* Attached list */}
              {failedLists.sites ? (
                <SettingsEmptyRow icon={Globe}>Couldn’t load the sites. Reload the page to try again.</SettingsEmptyRow>
              ) : sites.length === 0 ? (
                <SettingsEmptyRow icon={Globe}>No sites attached yet.</SettingsEmptyRow>
              ) : (
                <div className="panel-list flex flex-col">
                  {sites.map(site => (
                    <SiteRow key={site.id} site={site} detaching={detachingId === site.id} onDetach={handleDetach} />
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {/* Danger zone */}
        {myRole !== null && (
          <>
            <Separator className="my-10" />
            <div id="danger" className="flex flex-col gap-4">
              <SettingsSectionHeader title="Danger zone" />

              {isOwner ? (
                <DangerRow
                  title="Delete this organization"
                  description="Removes it for all members. Its sites aren't deleted — they're detached and stay with their owners. This cannot be undone."
                  action={
                  <ConfirmDialog
                    trigger={<Button variant="outline" size="sm" className={DESTRUCTIVE_OUTLINE_BUTTON}>Delete organization</Button>}
                    title={`Delete "${org?.name}"?`}
                    description="This removes the organization and its membership. Its sites are detached but kept. This cannot be undone."
                    confirmLabel="Yes, delete"
                    variant="destructive"
                    onConfirm={handleDelete}
                  />
                  }
                />
              ) : (
                <DangerRow
                  title="Leave this organization"
                  description="Removes your access to all of its sites. You'll need to be re-invited to get it back."
                  action={
                  <ConfirmDialog
                    trigger={<Button variant="outline" size="sm" className={DESTRUCTIVE_OUTLINE_BUTTON}>Leave organization</Button>}
                    title={`Leave "${org?.name}"?`}
                    description="You will lose access to every site in this organization immediately."
                    confirmLabel="Yes, leave"
                    variant="destructive"
                    onConfirm={handleLeave}
                  />
                  }
                />
              )}
            </div>
          </>
        )}
      </div>
    </SettingsShell>
  );
}
