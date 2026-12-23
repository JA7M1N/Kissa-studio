"use client";

import { useEffect } from "react";

/**
 * Browser analytics: page views only, grouped by workspace. Autocapture and session recording
 * stay off so no script text leaves the page. Loaded lazily, and only when a key is set.
 */
export function PostHogIdentify({ userId, workspaceId, plan }: { userId: string; workspaceId: string; plan: string }) {
  useEffect(() => {
    const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
    if (!key) return;
    let cancelled = false;
    void import("posthog-js").then(({ default: posthog }) => {
      if (cancelled) return;
      if (!posthog.__loaded) {
        posthog.init(key, {
          api_host: process.env.NEXT_PUBLIC_POSTHOG_HOST ?? "https://us.i.posthog.com",
          autocapture: false,
          capture_pageview: "history_change",
          disable_session_recording: true,
          mask_all_text: true,
          person_profiles: "identified_only",
        });
      }
      posthog.identify(userId);
      posthog.group("workspace", workspaceId, { plan });
    });
    return () => {
      cancelled = true;
    };
  }, [userId, workspaceId, plan]);
  return null;
}
