import { memo } from "react";
import { RoleBadge } from "@/components/RoleBadge";
import { UserAvatar } from "@/components/UserAvatar";
import { UserProfileCard } from "@/components/UserProfileCard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ROLE_LABELS, type Role } from "@/lib/roleStyles";

interface MemberFields<R> { userId: string; name: string; email: string; role: R; accepted: boolean; personalPlan?: "free" | "ink"; personalPlanStyle?: string | null }

interface MemberRowProps<R extends Role, M extends MemberFields<R>> {
  member: M;
  isMe: boolean;
  myRole: R | null;
  /** Roles the current user may hand out. */
  assignableRoles: R[];
  removing: boolean;
  onRoleChange: (member: M, role: R) => void;
  onRemove: (member: M) => void;
}

function MemberRowInner<R extends Role, M extends MemberFields<R>>({ member, isMe, myRole, assignableRoles, removing, onRoleChange, onRemove }: MemberRowProps<R, M>) {
  const isPending = !member.accepted;
  // Owners manage everyone else; admins manage only the roles below theirs.
  const canRemove = !isMe && member.role !== "owner" && (myRole === "owner" || (myRole === "admin" && member.role !== "admin"));

  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <UserProfileCard userId={member.userId} name={member.name}>
        <button type="button" className="-mx-1 flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded px-1 py-0.5 text-left transition-colors hover:bg-muted/50">
          <UserAvatar userId={member.userId} name={member.name} className="size-8 shrink-0 text-xs" personalPlan={member.personalPlan} personalPlanStyle={member.personalPlanStyle} />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-medium">
              {member.name}
              {isMe && <span className="ml-1.5 text-xs text-muted-foreground">(you)</span>}
            </span>
            <span className="truncate text-xs text-muted-foreground">{member.email}</span>
          </div>
        </button>
      </UserProfileCard>

      <div className="flex shrink-0 items-center gap-3">
        {isPending ? (
          <Badge variant="warning">Pending</Badge>
        ) : canRemove ? (
          <Select value={member.role} onValueChange={val => onRoleChange(member, val as R)}>
            <SelectTrigger className="h-9 sm:h-8 w-28 text-xs" aria-label={`Role for ${member.name}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {assignableRoles.map(role => (
                <SelectItem key={role} value={role} className="text-xs">{ROLE_LABELS[role]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <RoleBadge role={member.role} />
        )}

        {canRemove && (
          <Button
            variant="ghost"
            size="sm"
            className="h-9 sm:h-8 px-2.5 text-muted-foreground hover:text-destructive"
            disabled={removing}
            onClick={() => onRemove(member)}
          >
            {removing ? (isPending ? "Canceling…" : "Removing…") : (isPending ? "Cancel" : "Remove")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** One person in a site's or organization's member list. Memoised so that typing
 *  in any of the page's fields doesn't redraw every row: keep the handlers and
 *  `assignableRoles` passed to it stable. */
export const MemberRow = memo(MemberRowInner) as typeof MemberRowInner;
