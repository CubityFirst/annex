import { useEffect, useState } from "react";
import { Laptop, Loader2, Monitor, Smartphone, Tablet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { getToken } from "@/lib/auth";
import { timeAgo } from "@/components/SearchPalette";

type DeviceKind = "phone" | "tablet" | "laptop" | "desktop";

export interface ActiveSession {
  id: string;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
  deviceKind: DeviceKind | null;
  clientLabel: string | null;
  ip: string | null;
  current: boolean;
}

function DeviceIcon({ kind }: { kind: DeviceKind | null }) {
  const Icon = kind === "phone" ? Smartphone : kind === "tablet" ? Tablet : kind === "laptop" ? Laptop : Monitor;
  return <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
}

// "Signed-in devices" row card of the Sign-in & security section: the user's
// own Annex sessions (GET /api/me/sessions), each revocable. Annex keeps its
// own sessions, separate from the identity service's, so this is where a
// session on a lost or shared device is ended.
export function SignedInDevices() {
  const { toast } = useToast();
  const [sessions, setSessions] = useState<ActiveSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokingOthers, setRevokingOthers] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/me/sessions", { headers: { Authorization: `Bearer ${getToken()}` } })
      .then(r => r.json() as Promise<{ ok: boolean; data?: { sessions: ActiveSession[] } }>)
      .then(json => {
        if (cancelled) return;
        if (json.ok && json.data) setSessions(json.data.sessions);
        else setFailed(true);
      })
      .catch(() => { if (!cancelled) setFailed(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  async function post(path: string, body?: unknown): Promise<boolean> {
    try {
      const res = await fetch(path, {
        method: "POST",
        headers: { Authorization: `Bearer ${getToken()}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      return ((await res.json()) as { ok?: boolean }).ok === true;
    } catch {
      return false;
    }
  }

  async function revoke(id: string) {
    setRevokingId(id);
    if (await post("/api/me/sessions/revoke", { sessionId: id })) {
      setSessions(prev => prev.filter(s => s.id !== id));
      toast({ title: "Device signed out" });
    } else {
      toast({ title: "Couldn't sign that device out", variant: "destructive" });
    }
    setRevokingId(null);
  }

  async function revokeOthers() {
    setRevokingOthers(true);
    if (await post("/api/me/sessions/revoke-others")) {
      setSessions(prev => prev.filter(s => s.current));
      toast({ title: "Other devices signed out" });
    } else {
      toast({ title: "Couldn't sign the other devices out", variant: "destructive" });
    }
    setRevokingOthers(false);
  }

  const others = sessions.filter(s => !s.current);
  // The device in use first, so "This device" is always on top.
  const ordered = [...sessions].sort((a, b) => Number(b.current) - Number(a.current));

  return (
    <div className="rounded-lg border border-border bg-card">
      <div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 className="text-sm font-medium">Signed-in devices</h3>
          <p className="text-[13px] leading-snug text-muted-foreground">
            Where you&apos;re signed in to Annex. Sign out any device you don&apos;t recognise or no longer use.
          </p>
        </div>
        {others.length > 0 && (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={revokingOthers} onClick={revokeOthers}>
              {revokingOthers ? "Signing out…" : "Sign out other devices"}
            </Button>
          </div>
        )}
      </div>
      {loading ? (
        <div className="flex justify-center border-t border-border py-5" role="status" aria-label="Loading signed-in devices">
          <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />
        </div>
      ) : failed ? (
        <p className="border-t border-border px-4 py-3 text-[13px] text-muted-foreground" role="alert">
          Couldn&apos;t load your signed-in devices. Reload the page to try again.
        </p>
      ) : (
        <ul className="divide-y divide-border border-t border-border">
          {ordered.map(s => (
            <li key={s.id} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <DeviceIcon kind={s.deviceKind} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="truncate text-sm font-medium">{s.clientLabel ?? "Unknown device"}</p>
                    {s.current && (
                      <span className="inline-flex h-6 items-center rounded-full bg-emerald-500/10 px-2.5 text-xs font-medium text-emerald-700 ring-1 ring-inset ring-emerald-500/20 dark:text-emerald-300">
                        This device
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[13px] text-muted-foreground">
                    {s.ip ? `${s.ip} · ` : ""}Signed in {timeAgo(s.createdAt)}
                    {!s.current && ` · Last active ${timeAgo(s.lastUsedAt)}`}
                  </p>
                </div>
              </div>
              {!s.current && (
                <Button size="sm" variant="outline" disabled={revokingId === s.id || revokingOthers} onClick={() => revoke(s.id)}>
                  {revokingId === s.id ? "Signing out…" : "Sign out"}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
