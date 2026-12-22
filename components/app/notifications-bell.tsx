"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Bell } from "lucide-react";
import { apiFetch } from "@/lib/client-api";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

type N = { id: string; kind: string; payload: { series_id?: string; episode_id?: string; number?: number; excerpt?: string; guest?: string }; read_at: string | null; created_at: string };

const TEXT: Record<string, (n: N) => string> = {
  mention: (n) => `You were mentioned on episode ${n.payload.number}: ${n.payload.excerpt ?? ""}`,
  review_requested: (n) => `Episode ${n.payload.number} was submitted for review`,
  approved: (n) => `Episode ${n.payload.number} was approved`,
  changes_requested: (n) => `Changes requested on episode ${n.payload.number}: ${n.payload.excerpt ?? ""}`,
  guest_comment: (n) => `${n.payload.guest ?? "A client"} commented on episode ${n.payload.number}: ${n.payload.excerpt ?? ""}`,
};

/** In-app notifications (polls every minute). */
export function NotificationsBell({ slug }: { slug: string }) {
  const [items, setItems] = useState<N[]>([]);
  const load = useCallback(() => apiFetch<{ notifications: N[] }>(`/api/w/${slug}/notifications`).then((r) => setItems(r.notifications)).catch(() => undefined), [slug]);
  useEffect(() => {
    void load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);
  const unread = items.filter((n) => !n.read_at).length;
  return (
    <DropdownMenu onOpenChange={(o) => o && unread && apiFetch(`/api/w/${slug}/notifications`, { method: "POST", body: JSON.stringify({ all: true }) }).then(load)}>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="ghost" aria-label={`Notifications${unread ? ` (${unread} unread)` : ""}`}>
          <Bell />
          {unread > 0 && <span className="bg-primary text-primary-foreground rounded-full px-1.5 text-xs">{unread}</span>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuLabel>Notifications</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {items.length === 0 && <p className="text-muted-foreground p-2 text-sm">Nothing yet.</p>}
        {items.slice(0, 15).map((n) => (
          <DropdownMenuItem key={n.id} asChild>
            <Link href={n.payload.series_id && n.payload.episode_id ? `/w/${slug}/series/${n.payload.series_id}/episodes/${n.payload.episode_id}` : `/w/${slug}`} className={`script-text block text-sm ${n.read_at ? "text-muted-foreground" : ""}`}>
              {(TEXT[n.kind] ?? (() => n.kind))(n)}
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
