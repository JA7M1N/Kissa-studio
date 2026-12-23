/** Analytics (no script text), log shipping, KPI helpers, digest text. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { eventForAudit, sanitizeProps, setAnalyticsSink, track, trackAudit, type AnalyticsSink } from "@/lib/server/analytics";
import { logShipper, shipTarget } from "@/lib/log-shipper";
import { median, minutesFromCreditMs } from "@/lib/server/kpis";
import { digestText } from "@/lib/server/admin";
import { isPlatformAdmin } from "@/lib/server/authz";

function memorySink() {
  const events: Parameters<AnalyticsSink["capture"]>[0][] = [];
  return { events, sink: { capture: (e) => void events.push(e) } satisfies AnalyticsSink };
}

afterEach(() => setAnalyticsSink(undefined));

describe("analytics", () => {
  it("drops anything that could carry script text", () => {
    expect(
      sanitizeProps({ language: "hi", episodes: 60, text: "Meera: tum kaun ho?", plain_text: "x", concept: "Ek bahu", title: "Ep 1", comment: "c", long: "a".repeat(65), multi: "a\nb", nested: { a: 1 }, ok: true }),
    ).toEqual({ language: "hi", episodes: 60, ok: true });
  });

  it("groups every event by workspace", () => {
    const { events, sink } = memorySink();
    setAnalyticsSink(sink);
    track("series_created", { userId: "u1", workspaceId: "w1", props: { genre: "revenge", concept: "secret plot" } });
    expect(events).toEqual([{ distinctId: "u1", event: "series_created", properties: { genre: "revenge", workspace_id: "w1", source: "server" }, groups: { workspace: "w1" } }]);
  });

  it("maps audit actions to product events with safe fields only", () => {
    expect(eventForAudit("export.pdf")).toBe("export_created");
    expect(eventForAudit("translation.edit")).toBe("line_edited");
    expect(eventForAudit("dub.completed")).toBe("dub_completed");
    expect(eventForAudit("comment.created")).toBeNull();
    const { events, sink } = memorySink();
    setAnalyticsSink(sink);
    trackAudit({ workspaceId: "w1", actorId: "u1", action: "export.fountain", payload: { series_id: "s", episodes: 12, bytes: 9 } });
    trackAudit({ workspaceId: "w1", actorId: "u1", action: "dub.completed", payload: { language: "ta", minutes: 1.5, cost_paise: 100, episode: 3 } });
    trackAudit({ workspaceId: "w1", actorId: "u1", action: "series.created", payload: { language: "hi", genre: "revenge", concept: "TOP SECRET" } });
    trackAudit({ workspaceId: "w1", actorId: "u1", action: "comment.created", payload: { body: "x" } });
    expect(events.map((e) => [e.event, e.properties])).toEqual([
      ["export_created", { action: "export.fountain", episodes: 12, type: "fountain", workspace_id: "w1", source: "server" }],
      ["dub_completed", { action: "dub.completed", language: "ta", minutes: 1.5, workspace_id: "w1", source: "server" }],
      ["series_created", { action: "series.created", language: "hi", genre: "revenge", workspace_id: "w1", source: "server" }],
    ]);
    expect(JSON.stringify(events)).not.toContain("SECRET");
  });

  it("never throws when the sink fails", () => {
    setAnalyticsSink({ capture: () => { throw new Error("down"); } });
    expect(() => track("hookcheck_used", { distinctId: "device:x" })).not.toThrow();
  });
});

describe("log shipping", () => {
  it("picks Axiom or Better Stack from env", () => {
    expect(shipTarget({})).toBeNull();
    expect(shipTarget({ AXIOM_TOKEN: "t", AXIOM_DATASET: "kissa" })).toEqual({ url: "https://api.axiom.co/v1/datasets/kissa/ingest", token: "t" });
    expect(shipTarget({ BETTERSTACK_SOURCE_TOKEN: "s", BETTERSTACK_INGEST_HOST: "https://s1.eu-nbg-2.betterstackdata.com/" })).toEqual({ url: "https://s1.eu-nbg-2.betterstackdata.com", token: "s" });
  });
  it("batches lines and posts them with the token", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}"));
    const s = logShipper({ url: "https://x.test/ingest", token: "tok" }, { maxBatch: 2, fetchImpl: fetchImpl as unknown as typeof fetch });
    s.write(JSON.stringify({ level: 30, time: 0, msg: "a" }) + "\n");
    s.write(JSON.stringify({ level: 30, time: 0, msg: "b" }) + "\n");
    await new Promise((r) => setTimeout(r, 10));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://x.test/ingest");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect(JSON.parse(String(init.body)).map((l: { msg: string }) => l.msg)).toEqual(["a", "b"]);
    s.end();
  });
});

describe("kpi helpers", () => {
  it("turns weighted credit-ms back into real minutes", () => {
    expect(minutesFromCreditMs(60_000, "dub_ai")).toBe(1);
    expect(minutesFromCreditMs(160_000, "dub_human_qa")).toBeCloseTo(1, 5);
    expect(median([5, 1, 3])).toBe(3);
    expect(median([1, 2, 3, 10])).toBe(2.5);
    expect(median([])).toBeNull();
  });
  it("writes a readable digest", () => {
    const t = digestText({ since: "", signups: 3, new_workspaces: 2, paid_conversions: 1, failed_jobs: 4, llm_paise: 12345, tts_paise: 5000, revenue_paise: 350000, open_takedowns: 1, overdue_takedowns: 1 }, "https://app.test");
    expect(t).toContain("New sign-ups: 3 (2 new workspaces)");
    expect(t).toContain("AI spend: ₹173.45 (LLM ₹123.45, TTS ₹50) vs revenue ₹3,500");
    expect(t).toContain("1 past the 2-hour SLA");
    expect(t).toContain("https://app.test/admin/kpis");
  });
  it("reads admins from ADMIN_EMAILS", () => {
    expect(isPlatformAdmin("Ops@Kissa.in", "ops@kissa.in, founder@kissa.in")).toBe(true);
    expect(isPlatformAdmin("writer@studio.in", "ops@kissa.in")).toBe(false);
    expect(isPlatformAdmin(null, "ops@kissa.in")).toBe(false);
  });
});
