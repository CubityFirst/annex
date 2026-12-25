import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SkeletonRows } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { CursorPaginationFooter } from "@/components/CursorPaginationFooter";
import { ListLoadError } from "@/components/ListLoadError";
import { SiteReportCard, UserReportCard } from "@/components/reports/SiteReportsList";
import { useCursorPagination } from "@/hooks/useCursorPagination";
import { type ReportListResult, listSiteReports, listUserReports } from "@/lib/api";

const STATUS_FILTERS = [
  { value: "current", label: "Current (open + acknowledged)" },
  { value: "open", label: "Open" },
  { value: "acknowledged", label: "Acknowledged" },
  { value: "resolved", label: "Resolved" },
  { value: "dismissed", label: "Dismissed" },
  { value: "all", label: "All" },
] as const;

// The filter card + paged card list shared by both tabs. Each tab owns its
// own status filter and pager; Radix unmounts the inactive tab, so switching
// back refetches page 1 - fine for a triage queue that should be fresh.
function ReportQueue<T extends { id: string }>({
  list,
  renderCard,
  emptyCurrent,
  ariaLabel,
}: {
  list: (params: { status: string; cursor?: string }, signal: AbortSignal) => Promise<ReportListResult<T>>;
  renderCard: (item: T, onChanged: () => void) => React.ReactNode;
  emptyCurrent: string;
  ariaLabel: string;
}) {
  const [status, setStatus] = useState("current");
  const pager = useCursorPagination<T>(async (cursor, signal) => {
    const res = await list({ status, cursor }, signal);
    return { items: res.reports, nextCursor: res.nextCursor };
  });

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Filter</CardTitle>
        </CardHeader>
        <CardContent>
          <Select value={status} onValueChange={next => { setStatus(next); pager.reset(); }}>
            <SelectTrigger className="w-full max-w-sm" aria-label={ariaLabel}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STATUS_FILTERS.map(f => (
                <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="pt-5">
          {pager.loading ? (
            <SkeletonRows count={5} className="h-24" />
          ) : pager.error ? (
            <ListLoadError pager={pager} />
          ) : pager.items.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {status === "current" ? emptyCurrent : "No reports match this filter."}
            </p>
          ) : (
            <div className="flex flex-col gap-3">
              {pager.items.map(item => renderCard(item, () => pager.refresh()))}
            </div>
          )}

          {!pager.error && <CursorPaginationFooter pager={pager} />}
        </CardContent>
      </Card>
    </div>
  );
}

export function ReportsPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Current Reports</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Abuse reports filed by visitors and members - sites via the published-site
          &quot;Report Site&quot; button, users via the profile card. Acknowledge a report
          to mark it as seen, then resolve or dismiss it.
        </p>
      </div>

      <Tabs defaultValue="sites">
        <TabsList>
          <TabsTrigger value="sites">Sites</TabsTrigger>
          <TabsTrigger value="users">Users</TabsTrigger>
        </TabsList>
        <TabsContent value="sites" className="mt-4">
          <ReportQueue
            list={listSiteReports}
            renderCard={(report, onChanged) => (
              <SiteReportCard key={report.id} report={report} showProject onChanged={onChanged} />
            )}
            emptyCurrent="No open site reports - all clear."
            ariaLabel="Filter site reports by status"
          />
        </TabsContent>
        <TabsContent value="users" className="mt-4">
          <ReportQueue
            list={listUserReports}
            renderCard={(report, onChanged) => <UserReportCard key={report.id} report={report} onChanged={onChanged} />}
            emptyCurrent="No open user reports - all clear."
            ariaLabel="Filter user reports by status"
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
