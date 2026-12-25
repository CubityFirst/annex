import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { BookOpen, Building2, Mail, MailCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { SettingsEmptyState } from "@/components/settings/SettingsShell";
import { RoleBadge } from "@/components/RoleBadge";
import type { Role } from "@/lib/roleStyles";
import { useToast } from "@/hooks/use-toast";
import { apiFetch, apiFetchJson } from "@/lib/apiFetch";
import { PAGE_PADDING, READING_CONTAINER } from "@/lib/pageContainer";

// Invites span both sites (projects) and orgs; `type` discriminates which.
interface PendingInvite {
  id: string;
  type: "site" | "org";
  role: Role;
  inviterName: string;
  createdAt: string;
  // site invites
  projectId?: string;
  projectName?: string;
  projectDescription?: string | null;
  // org invites
  organizationId?: string;
  organizationName?: string;
}

export function PendingInvitesPage() {
  const [invites, setInvites] = useState<PendingInvite[]>([]);
  const [acting, setActing] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const navigate = useNavigate();
  const { toast } = useToast();

  useEffect(() => {
    // Cancel on unmount so a duplicate StrictMode-mount fetch that loses the
    // race (or fails) can't replace an already-loaded list with the error panel.
    let cancelled = false;
    apiFetchJson<PendingInvite[]>("/api/pending-invites")
      .then(result => {
        if (cancelled || result.redirected) return;
        if (result.ok && result.data) setInvites(result.data);
        else setLoadError("Could not load your pending invites. Please try again.");
      })
      .catch(() => { if (!cancelled) setLoadError("Could not load your pending invites. Please try again."); });
    return () => { cancelled = true; };
  }, []);

  async function respond(invite: PendingInvite, action: "accept" | "decline") {
    if (acting) return;
    setActing(invite.id);
    const isOrg = invite.type === "org";
    const accept = action === "accept";
    try {
      const res = await apiFetch(`/api/pending-invites/${invite.id}${accept ? "/accept" : ""}${isOrg ? "?type=org" : ""}`, {
        method: accept ? "POST" : "DELETE",
      });
      if (!res.ok) throw new Error();
      setInvites(prev => prev.filter(i => i.id !== invite.id));
      if (accept) navigate(isOrg ? `/orgs/${invite.organizationId}` : `/projects/${invite.projectId}`);
      else setStatusMessage(`Declined invite to ${isOrg ? invite.organizationName : invite.projectName}.`);
    } catch {
      toast({ title: `Could not ${action} the invite.`, description: "Please try again.", variant: "destructive" });
    } finally {
      setActing(null);
    }
  }

  return (
    <div className={PAGE_PADDING}>
    <div className={READING_CONTAINER}>
      <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight">Invites</h1>
      <p className="mt-1.5 text-sm text-muted-foreground">
        Pending invitations to sites and organizations. Accept or decline each one.
      </p>
      {/* The hairline only earns its place above a list; an empty state just
          gets the space. */}
      {invites.length > 0 && !loadError ? <Separator className="mb-8 mt-7" /> : <div className="h-8" />}

      <div aria-live="polite" className="sr-only">{statusMessage}</div>

      {loadError ? (
        <div role="alert">
          <SettingsEmptyState icon={Mail} title="Couldn't load invites" hint={loadError} />
        </div>
      ) : invites.length === 0 ? (
        <SettingsEmptyState icon={MailCheck} title="No pending invites" hint="You're all caught up." />
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {invites.map(invite => {
            const isOrg = invite.type === "org";
            const title = isOrg ? invite.organizationName : invite.projectName;
            return (
              <li key={invite.id} className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:gap-4">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-muted/40">
                    {isOrg
                      ? <Building2 className="size-4 text-muted-foreground" aria-hidden="true" />
                      : <BookOpen className="size-4 text-muted-foreground" aria-hidden="true" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <p className="truncate text-sm font-medium">{title}</p>
                      <RoleBadge role={invite.role} />
                    </div>
                    {!isOrg && invite.projectDescription && (
                      <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{invite.projectDescription}</p>
                    )}
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {isOrg ? "Organization" : "Site"} · Invited by{" "}
                      <span className="font-medium text-foreground">{invite.inviterName}</span>
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 gap-2 sm:pl-0 pl-12">
                  <Button
                    variant="outline"
                    className="min-h-10 flex-1 sm:min-h-9 sm:flex-none"
                    onClick={() => respond(invite, "decline")}
                    disabled={acting === invite.id}
                  >
                    Decline
                  </Button>
                  <Button
                    className="min-h-10 flex-1 sm:min-h-9 sm:flex-none"
                    onClick={() => respond(invite, "accept")}
                    disabled={acting === invite.id}
                  >
                    Accept
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
    </div>
  );
}
