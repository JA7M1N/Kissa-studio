/** generateStructured against the real llm_calls table (mock providers, real Postgres). */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { z } from "zod";
import * as s from "@/db/schema";
import { createGateway } from "@/lib/server/llm/gateway";
import { dbUsageStore, monthStartIst } from "@/lib/server/llm/store";
import { llmUsage } from "@/lib/server/llm/usage";
import { parsePricing } from "@/lib/server/llm/pricing";
import { hasTestDb, resetTestDb, testClient } from "../helpers/db";
import { mockProvider } from "../unit/llm/helpers";

describe.skipIf(!hasTestDb)("LLM gateway with Postgres", () => {
  let ctx: ReturnType<typeof testClient>;
  let wsId: string;
  const pricing = () =>
    parsePricing({ models: [{ provider: "openai", model: "gpt-6.2-sol", input_per_million_usd: 2, output_per_million_usd: 10 }] }, 88);
  const schema = z.array(z.object({ number: z.number(), hook_score: z.number() }));
  const req = () => ({
    feature: "beats.score" as const, messages: [{ role: "user" as const, content: "score" }], maxTokens: 500,
    workspaceId: wsId, promptId: "beats.score", promptVersion: "v1",
  });

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    const [ws] = await ctx.db.insert(s.workspaces).values({
      name: "Demo", slug: "demo", settings: { monthly_llm_budget_paise: 150 },
    }).returning();
    wsId = ws.id;
  });
  afterAll(async () => ctx?.client.end());

  it("one generateStructured call returns typed data and writes one llm_calls row", async () => {
    const openai = mockProvider("openai", [JSON.stringify({ result: [{ number: 1, hook_score: 9 }] })]);
    const gw = createGateway({ providers: { openai: openai.provider }, store: dbUsageStore(ctx.db), pricing });
    const { data } = await gw.generateStructured(req(), schema);
    expect(data).toEqual([{ number: 1, hook_score: 9 }]);
    const rows = await ctx.db.select().from(s.llmCalls).where(eq(s.llmCalls.workspace_id, wsId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "ok", provider: "openai", cost_paise: 62, prompt_id: "beats.score" });
  });

  it("the budget cap reads month-to-date spend from llm_calls", async () => {
    const openai = mockProvider("openai", [JSON.stringify({ result: [] })]);
    const gw = createGateway({ providers: { openai: openai.provider }, store: dbUsageStore(ctx.db), pricing });
    await gw.generateStructured(req(), schema); // 62 + 62 = 124 < 150
    await gw.generateStructured(req(), schema); // 186 ≥ 150 after this call
    await expect(gw.generateStructured(req(), schema)).rejects.toMatchObject({ code: "LLM_BUDGET_EXCEEDED" });
  });

  it("usage report groups cost by feature, model and day", async () => {
    const now = new Date();
    const r = await llmUsage(wsId, monthStartIst(now), now, ctx.db);
    expect(r.total_paise).toBe(186);
    expect(r.byFeature).toEqual([expect.objectContaining({ key: "beats.score", calls: 3, cost_paise: 186 })]);
    expect(r.byModel[0].key).toBe("openai/gpt-6.2-sol");
    expect(r.byDay).toHaveLength(1);
  });
});
