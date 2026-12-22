"use client";

import { useEffect, useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/client";

/** Supabase Realtime presence per episode: who else has this episode open. */
export function usePresence(episodeId: string, me: { userId: string; label: string }, editing: boolean) {
  const [others, setOthers] = useState<{ userId: string; label: string; editing: boolean }[]>([]);
  useEffect(() => {
    if (!process.env.NEXT_PUBLIC_SUPABASE_URL) return;
    let channel: ReturnType<ReturnType<typeof supabaseBrowser>["channel"]> | null = null;
    try {
      const sb = supabaseBrowser();
      channel = sb.channel(`episode:${episodeId}`, { config: { presence: { key: me.userId } } });
      channel
        .on("presence", { event: "sync" }, () => {
          const state = channel!.presenceState<{ label: string; editing: boolean }>();
          setOthers(
            Object.entries(state)
              .filter(([k]) => k !== me.userId)
              .map(([k, v]) => ({ userId: k, label: v[0]?.label ?? "Someone", editing: !!v[0]?.editing })),
          );
        })
        .subscribe((status) => {
          if (status === "SUBSCRIBED") void channel!.track({ label: me.label, editing });
        });
    } catch {
      /* Realtime is optional */
    }
    return () => {
      if (channel) void channel.unsubscribe();
    };
  }, [episodeId, me.userId, me.label, editing]);
  return others;
}
