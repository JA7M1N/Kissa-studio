/** Onboarding checklist, platform presets, Hook Checker input, UI locale, pricing table, messages. */
import { describe, expect, it, vi } from "vitest";
import en from "@/messages/en.json";
import hi from "@/messages/hi.json";
import { buildChecklist, newlyDone, ONBOARDING_STEPS, stepHref } from "@/lib/onboarding";
import { platformProfileInput, presetInput, profileRow } from "@/lib/platform-presets";
import { hookCheckInput, overallScore, positionNote } from "@/lib/hookcheck";
import { pickLocale } from "@/i18n/config";
import { pricingRows, rupees } from "@/lib/billing/pricing-table";
import { PLANS } from "@/lib/billing/plans";
import { verifyTurnstile } from "@/lib/server/public-tools";

function keys(o: unknown, prefix = ""): string[] {
  if (Array.isArray(o)) return o.flatMap((v, i) => keys(v, `${prefix}[${i}]`));
  if (o && typeof o === "object") return Object.entries(o).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k));
  return [prefix];
}

describe("onboarding checklist", () => {
  it("hides studio steps for non-studio plans", () => {
    const c = buildChecklist({}, {}, false);
    expect(c.steps.map((s) => s.key)).toEqual(["profile", "series", "bible", "beats", "draft", "invite"]);
    expect(buildChecklist({}, {}, true).total).toBe(ONBOARDING_STEPS.length);
  });
  it("counts progress and points to the first open step", () => {
    const c = buildChecklist({ profile: true, series: true, beats: true }, {}, false);
    expect(c.done).toBe(3);
    expect(c.next).toBe("bible");
    expect(c.complete).toBe(false);
  });
  it("keeps a step ticked once seen, even if its data is gone", () => {
    const c = buildChecklist({}, { profile: "2026-12-23T00:00:00Z" }, false);
    expect(c.steps[0]).toEqual({ key: "profile", done: true, doneAt: "2026-12-23T00:00:00Z" });
    expect(newlyDone({ profile: true, series: true }, { profile: "x" })).toEqual(["series"]);
  });
  it("links each step into the app", () => {
    expect(stepHref("profile", "acme")).toBe("/w/acme/settings/platforms");
    expect(stepHref("beats", "acme", "s1")).toBe("/w/acme/series/s1/beats");
    expect(stepHref("beats", "acme")).toBe("/w/acme/series");
  });
});

describe("platform presets", () => {
  it("has the three presets from the brief", () => {
    expect(presetInput("standard")).toMatchObject({ episode_count: 60, paywall_episode: 11 });
    expect(presetInput("short")).toMatchObject({ episode_count: 80, paywall_episode: 10 });
    expect(presetInput("branded")).toMatchObject({ episode_count: 10, paywall_episode: 0 });
  });
  it("maps no paywall to every episode free", () => {
    expect(profileRow(presetInput("branded"))).toMatchObject({ free_episodes: 10, paywall_episode: 11 });
    expect(profileRow(presetInput("standard"))).toMatchObject({ free_episodes: 10, paywall_episode: 11 });
  });
  it("rejects inverted lengths and a paywall past the end", () => {
    expect(platformProfileInput.safeParse({ ...presetInput("standard"), episode_seconds_min: 120, episode_seconds_max: 60 }).success).toBe(false);
    expect(platformProfileInput.safeParse({ ...presetInput("branded"), paywall_episode: 12 }).success).toBe(false);
  });
});

describe("hook checker input", () => {
  const base = { language: "hi", episode_number: 1, paywall_episode: 11 };
  it("limits by graphemes, not code units", () => {
    // "क्षि" is 1 grapheme but 4 code units: 2,500 of them is allowed.
    const deva = "क्षि".repeat(2500);
    expect(deva.length).toBe(10000);
    expect(hookCheckInput.safeParse({ ...base, text: deva }).success).toBe(true);
    expect(hookCheckInput.safeParse({ ...base, text: deva + "क" }).success).toBe(false);
    expect(hookCheckInput.safeParse({ ...base, text: "   " }).success).toBe(false);
  });
  it("normalises to NFC", () => {
    const r = hookCheckInput.parse({ ...base, text: "क़" /* क + nukta */ });
    expect(r.text).toBe("क़".normalize("NFC"));
  });
  it("explains the episode's position", () => {
    expect(positionNote(10, 11)).toMatch(/half-reveal/);
    expect(positionNote(5, 11)).toMatch(/drop-off/);
    expect(positionNote(1, 0)).toMatch(/Episode 1/);
    expect(positionNote(10, 0)).not.toMatch(/paywall/);
    expect(overallScore(8, 7)).toBe(8);
  });
});

describe("UI locale", () => {
  it("prefers the cookie, then Accept-Language order", () => {
    expect(pickLocale("hi", "en-US")).toBe("hi");
    expect(pickLocale(undefined, "hi-IN,hi;q=0.9,en;q=0.8")).toBe("hi");
    expect(pickLocale(undefined, "en-IN,hi;q=0.9")).toBe("en");
    expect(pickLocale("fr", null)).toBe("en");
  });
  it("has the same message keys in English and Hindi", () => {
    expect(keys(hi).sort()).toEqual(keys(en).sort());
  });
  it("Hindi messages are in Devanagari", () => {
    expect(hi.onboarding.title).toMatch(/[\u0900-\u097F]/);
    expect(hi.nav.series).toMatch(/[\u0900-\u097F]/);
  });
});

describe("pricing table", () => {
  it("is generated from plans.json", () => {
    const rows = pricingRows();
    expect(rows.map((r) => r.code).sort()).toEqual(Object.keys(PLANS.plans).sort());
    const studio = rows.find((r) => r.code === "studio")!;
    expect(studio).toMatchObject({ pricePaise: PLANS.plans.studio.price_paise, perSeat: true, includedMinutes: 30, highlight: true });
    expect(rows[0].pricePaise).toBe(0);
  });
  it("follows edits to the config", () => {
    const cfg = structuredClone(PLANS);
    cfg.plans.writer.price_paise = 59900;
    expect(pricingRows(cfg).find((r) => r.code === "writer")!.pricePaise).toBe(59900);
    expect(rupees(59900)).toBe("₹599");
    expect(rupees(350000)).toBe("₹3,500");
  });
});

describe("turnstile", () => {
  it("is skipped without a secret and enforced with one", async () => {
    vi.stubEnv("TURNSTILE_SECRET_KEY", "");
    expect(await verifyTurnstile(undefined, "1.2.3.4")).toBe(true);
    vi.stubEnv("TURNSTILE_SECRET_KEY", "sec");
    expect(await verifyTurnstile(undefined, "1.2.3.4")).toBe(false);
    const ok = vi.fn(async () => new Response(JSON.stringify({ success: true })));
    expect(await verifyTurnstile("tok", "1.2.3.4", ok as unknown as typeof fetch)).toBe(true);
    const body = (ok.mock.calls[0] as unknown as [string, RequestInit])[1].body as URLSearchParams;
    expect(body.get("secret")).toBe("sec");
    expect(body.get("remoteip")).toBe("1.2.3.4");
    const bad = vi.fn(async () => new Response(JSON.stringify({ success: false })));
    expect(await verifyTurnstile("tok", "1.2.3.4", bad as unknown as typeof fetch)).toBe(false);
    vi.unstubAllEnvs();
  });
});
