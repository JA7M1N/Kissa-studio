import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { contentSecurityPolicy, securityHeaders } from "@/lib/security-headers";
import { MEDIA_QUEUES, parseGroup, queuesFor, schedulesCrons } from "@/worker/groups";
import { JOB_NAMES } from "@/lib/server/jobs";
import { clampTtl, MAX_SIGNED_URL_SECONDS } from "@/lib/server/storage";
import nextConfig from "@/next.config";

describe("security headers", () => {
  const csp = contentSecurityPolicy({ supabaseUrl: "https://abc.supabase.co" });
  const dir = (name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";

  it("allows exactly the third parties the app uses", () => {
    expect(dir("script-src")).toContain("https://checkout.razorpay.com");
    expect(dir("script-src")).toContain("https://challenges.cloudflare.com");
    expect(dir("script-src")).toContain("https://*.posthog.com");
    expect(dir("connect-src")).toContain("https://abc.supabase.co");
    expect(dir("connect-src")).toContain("wss://abc.supabase.co");
    expect(dir("connect-src")).toContain("https://*.ingest.sentry.io");
    expect(dir("connect-src")).toContain("https://*.r2.cloudflarestorage.com");
    expect(dir("frame-src")).toContain("https://api.razorpay.com");
  });

  it("is strict by default", () => {
    expect(dir("frame-ancestors")).toBe("frame-ancestors 'none'");
    expect(dir("object-src")).toBe("object-src 'none'");
    expect(dir("script-src")).not.toContain("unsafe-eval");
    expect(csp).toContain("upgrade-insecure-requests");
    expect(contentSecurityPolicy({ dev: true })).toContain("'unsafe-eval'");
  });

  it("sends HSTS in production and DENY framing except review pages", () => {
    const h = Object.fromEntries(securityHeaders().map((x) => [x.key, x.value]));
    expect(h["Strict-Transport-Security"]).toMatch(/max-age=63072000/);
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    const review = Object.fromEntries(securityHeaders({ frameAncestors: "'self'" }).map((x) => [x.key, x.value]));
    expect(review["X-Frame-Options"]).toBe("SAMEORIGIN");
    expect(review["Content-Security-Policy"]).toContain("frame-ancestors 'self'");
    expect(securityHeaders({ dev: true }).some((x) => x.key === "Strict-Transport-Security")).toBe(false);
  });

  it("next.config applies them to every route, with /r/* allowed same-origin framing", async () => {
    const rules = await nextConfig.headers!();
    const all = rules.find((r) => r.source.includes("(?!r/)"))!;
    const review = rules.find((r) => r.source.startsWith("/r/"))!;
    expect(all.headers.find((h) => h.key === "Content-Security-Policy")?.value).toContain("frame-ancestors 'none'");
    expect(review.headers.find((h) => h.key === "Content-Security-Policy")?.value).toContain("frame-ancestors 'self'");
    expect(nextConfig.poweredByHeader).toBe(false);
  });
});

describe("worker groups", () => {
  it("splits every queue between jobs and media with no overlap", () => {
    const jobs = queuesFor("jobs");
    const media = queuesFor("media");
    expect([...jobs, ...media].sort()).toEqual([...JOB_NAMES].sort());
    expect(media.sort()).toEqual([...MEDIA_QUEUES].sort());
    expect(jobs.filter((q) => media.includes(q))).toEqual([]);
    expect(queuesFor("all")).toHaveLength(JOB_NAMES.length);
  });

  it("schedules crons only once", () => {
    expect(schedulesCrons("jobs")).toBe(true);
    expect(schedulesCrons("media")).toBe(false);
  });

  it("rejects unknown groups", () => {
    expect(parseGroup(undefined)).toBe("all");
    expect(parseGroup("media")).toBe("media");
    expect(() => parseGroup("gpu")).toThrow(/WORKER_GROUP/);
  });
});

describe("signed URLs", () => {
  it("never last longer than an hour", () => {
    expect(MAX_SIGNED_URL_SECONDS).toBe(3600);
    expect(clampTtl(6 * 3600)).toBe(3600);
    expect(clampTtl(900)).toBe(900);
    expect(clampTtl(0)).toBe(1);
  });
});
