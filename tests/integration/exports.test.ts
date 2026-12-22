/** Export job end to end: data loading, shot lists (cached), files, asset rows, audit. */
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as s from "@/db/schema";
import { createSeries } from "@/lib/server/series";
import { saveVersion } from "@/lib/server/scripts";
import { exportDownloadUrl, loadExportData } from "@/lib/server/exports";
import { exportOptionsSchema } from "@/lib/schemas/exports";
import { createGateway } from "@/lib/server/llm/gateway";
import { dbUsageStore } from "@/lib/server/llm/store";
import { parsePricing } from "@/lib/server/llm/pricing";
import { structuredVia } from "@/lib/server/llm/providers/base";
import { memoryStorage } from "@/lib/server/storage";
import type { GenerateResult, LLMProvider, ProviderRequest } from "@/lib/server/llm/types";
import type { Block } from "@/lib/schemas/script";
import { runExport } from "@/worker/exports/run";
import { createAuthUser, hasTestDb, resetTestDb, testClient } from "../helpers/db";

const blocks = (n: number): Block[] => [
  { id: "b1", type: "scene", text: `INT. ${n % 2 ? "HAVELI" : "OFFICE"} - NIGHT` },
  { id: "h", type: "hook_marker" },
  { id: "b2", type: "dialogue", character: "Meera", text: `एपिसोड ${n} में क्षमा माँगो।`, est_ms: 2000 },
  { id: "c", type: "cliffhanger_marker" },
  { id: "b3", type: "action", text: "Door slams." },
];

describe.skipIf(!hasTestDb)("exports", () => {
  let ctx: ReturnType<typeof testClient>;
  let wsId: string, userId: string, seriesId: string;
  const calls: ProviderRequest[] = [];
  const store = memoryStorage();
  const fakePdf = async (html: string) => Buffer.from(`%PDF-1.7 fake ${html.length}`);

  async function generate(req: ProviderRequest): Promise<GenerateResult> {
    calls.push(req);
    const body = { shots: [{ shot_no: 1, block_ids: ["b1", "b2", "zzz"], framing: "MCU", vertical_note: "Tight on Meera", characters: ["Meera"], location: "Haveli", props: ["diya"], wardrobe: ["red saree"], est_seconds: 4 }] };
    return { text: JSON.stringify(body), inputTokens: 5, outputTokens: 5, provider: "anthropic", model: req.model, latencyMs: 1 };
  }
  const provider: LLMProvider = { id: "anthropic", generate, generateStructured: (r, sc) => structuredVia(generate, r, sc) };
  const gw = () => createGateway({ providers: { anthropic: provider }, store: dbUsageStore(ctx.db), pricing: () => parsePricing({ models: [] }, 88) });

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    userId = await createAuthUser(ctx.client, "asha@test.local");
    const [ws] = await ctx.db.insert(s.workspaces).values({ name: "Kissa Films", slug: "exp-ws" }).returning();
    wsId = ws.id;
    await ctx.db.insert(s.members).values({ workspace_id: wsId, user_id: userId, role: "head_writer" });
    seriesId = (await createSeries({ userId }, ws, { concept: "Haveli secrets and revenge", genre: "revenge", language: "hi" }, ctx.db)).id;
    for (let n = 1; n <= 3; n++) {
      const [ep] = await ctx.db.insert(s.episodes).values({ series_id: seriesId, number: n, status: n <= 2 ? "approved" : "draft" }).returning();
      await saveVersion(ctx.db, { episodeId: ep.id, content: { blocks: blocks(n), language: "hi", script: "Deva", est_total_ms: 60000 }, authorId: null, source: "ai", aiSharePct: 100, metadata: {} });
      await saveVersion(ctx.db, { episodeId: ep.id, content: { blocks: blocks(n), language: "hi", script: "Deva", est_total_ms: 61000 }, authorId: userId, source: "mixed", aiSharePct: 90, metadata: {} });
    }
  });
  afterAll(async () => ctx?.client.end());

  it("loads approved episodes only by default and credits version authors", async () => {
    const d = await loadExportData(wsId, seriesId, userId, exportOptionsSchema.parse({}), ctx.db);
    expect(d.episodes.map((e) => e.number)).toEqual([1, 2]);
    expect(d.credited_writers).toEqual(["asha@test.local"]);
    expect(d.studio).toBe("Kissa Films");
    const all = await loadExportData(wsId, seriesId, userId, exportOptionsSchema.parse({ approved_only: false, from: 2 }), ctx.db);
    expect(all.episodes.map((e) => e.number)).toEqual([2, 3]);
  });

  it("builds the writers' package with a manifest, caches shot lists and records the asset", async () => {
    const r = await runExport(
      { workspaceId: wsId, userId, seriesId, kind: "package", options: { shot_list: true } },
      { gateway: gw(), database: ctx.db, storage: store, pdf: fakePdf },
    );
    expect(calls.filter((c) => c.feature === "export.shotlist")).toHaveLength(2);
    const [asset] = await ctx.db.select().from(s.mediaAssets).where(eq(s.mediaAssets.id, r.asset_id));
    expect(asset.kind).toBe("zip");
    expect(asset.metadata).toMatchObject({ ai_assisted: true, export_kind: "package", episodes: [1, 2] });
    const zip = await JSZip.loadAsync(store.objects.get(asset.storage_key)!);
    const names = Object.keys(zip.files).sort();
    expect(names.some((n) => n.endsWith(".pdf"))).toBe(true);
    expect(names.some((n) => n.endsWith(".fountain"))).toBe(true);
    expect(names.some((n) => n.endsWith(".xlsx"))).toBe(true);
    expect(names).toContain("manifest.json");
    const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"));
    expect(manifest).toMatchObject({ series_id: seriesId, exported_by: userId, ai_share_by_episode: { "1": 90, "2": 90 } });
    const json = JSON.parse(await zip.file(names.find((n) => n.endsWith(".json") && n !== "manifest.json")!)!.async("string"));
    // unknown block ids from the model are dropped
    expect(json.episodes[0].shot_list[0].block_ids).toEqual(["b1", "b2"]);
    const fountain = await zip.file(names.find((n) => n.endsWith(".fountain"))!)!.async("string");
    expect(fountain).toContain("# Episode 1");
    const audits = await ctx.db.select().from(s.auditLog).where(eq(s.auditLog.action, "export.package"));
    expect(audits).toHaveLength(1);

    // second export reuses the cached shot lists
    calls.length = 0;
    await runExport({ workspaceId: wsId, userId, seriesId, kind: "xlsx", options: { shot_list: true } }, { gateway: gw(), database: ctx.db, storage: store, pdf: fakePdf });
    expect(calls).toHaveLength(0);
  });

  it("refuses an empty range and signs downloads only inside the workspace", async () => {
    const err = await runExport({ workspaceId: wsId, userId, seriesId, kind: "pdf", options: { from: 3, to: 3 } }, { gateway: gw(), database: ctx.db, storage: store, pdf: fakePdf }).catch((e) => e);
    expect(err.code).toBe("CONFLICT");
    const [a] = await ctx.db.select().from(s.mediaAssets).limit(1);
    expect(await exportDownloadUrl(wsId, a.id, { database: ctx.db, storage: store })).toContain(a.storage_key);
    const [other] = await ctx.db.insert(s.workspaces).values({ name: "X", slug: "other-x" }).returning();
    expect((await exportDownloadUrl(other.id, a.id, { database: ctx.db, storage: store }).catch((e) => e)).code).toBe("NOT_FOUND");
  });
});
