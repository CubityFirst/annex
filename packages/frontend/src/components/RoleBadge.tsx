import { ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ROLE_BADGE_CLASSES, ROLE_LABELS, type Role } from "@/lib/roleStyles";

export function RoleBadge({ role }: { role: Role }) {
  return (
    <Badge variant="outline" className={`shrink-0 text-xs font-medium ${ROLE_BADGE_CLASSES[role]}`}>
      {ROLE_LABELS[role]}
    </Badge>
  );
}

/** Collapsed "Role permissions" disclosure shown under an invite form, listing
 *  the roles in the order given. */
export function RolePermissions({ descriptions }: { descriptions: Partial<Record<Role, string>> }) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group -ml-0.5 inline-flex h-8 items-center gap-1 rounded-md px-0.5 text-[13px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronRight className="h-3.5 w-3.5 transition-transform group-data-[state=open]:rotate-90" aria-hidden />
        Role permissions
      </CollapsibleTrigger>
      <CollapsibleContent>
        {/* Fixed badge column so every description starts at the same x. */}
        <dl className="mt-1 grid grid-cols-[5rem_1fr] items-baseline gap-x-3 gap-y-2 rounded-lg border border-border bg-card p-4">
          {(Object.keys(descriptions) as Role[]).map(role => (
            <div key={role} className="contents">
              <dt><RoleBadge role={role} /></dt>
              <dd className="text-[13px] leading-snug text-muted-foreground">{descriptions[role]}</dd>
            </div>
          ))}
        </dl>
      </CollapsibleContent>
    </Collapsible>
  );
}
