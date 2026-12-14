import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createGateway } from "@/lib/server/llm/gateway";
import { parsePricing } from "@/lib/server/llm/pricing";
import { AppError } from "@/lib/app-error";
import { baseReq, memoryStore, mockProvider } from "./helpers";

const pricing = () =>
  parsePricing(
    {
      models: [
        { provider: "openai", model: "gpt-6.2-sol", input_per_million_usd: 2, output_per_million_usd: 10 },
        { provider: "google", model: "gemini-3.1-pro-preview", input_per_million_usd: 2, output_per_million_usd: 12 },
        { provider: "anthropic", model: "claude-opus-5-5", input_per_million_usd: 4, output_per_million_usd: 20 },
      ],
    },
    88,
  );

const BeatScore = z.object({
  number: z.number().int(),
  hook_score: z.number().min(0).max(10),
  cliffhanger_score: z.number().min(0).max(10),
  novelty_score: z.number().min(0).max(10),
  issues: z.array(z.string()),
  fix_suggestion: z.string(),
});
const Scores = z.array(BeatScore);
const good = JSON.stringify({
  result: [{ number: 1, hook_score: 8, cliffhanger_score: 6, novelty_score: 9, issues: [], fix_suggestion: "Cut on the slap, not after it." }],
});

describe("gateway.generateStructured", () => {
  it("returns validated typed data and logs one ok row", async () => {
    const openai = mockProvider("openai", [good]);
    const { store, rows } = memoryStore();
    const gw = createGateway({ providers: { openai: openai.provider }, store, pricing });
    const { data, raw } = await gw.generateStructured({ ...baseReq, feature: "beats.score" }, Scores);
    expect(data[0].hook_score).toBe(8);
    expect(raw.provider).toBe("openai");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "ok", feature: "beats.score", provider: "openai", model: "gpt-6.2-sol" });
    // 1000 in * 17600 + 500 out * 88000 → 17.6 + 44 = 61.6 → 62 paise
    expect(rows[0].cost_paise).toBe(62);
    // native JSON schema was passed, wrapped in an object because the root is an array
    expect(openai.calls[0].jsonSchema).toMatchObject({ type: "object", required: ["result"] });
  });

  it("falls back to the next provider when the first throws", async () => {
    const openai = mockProvider("openai", [Object.assign(new Error("overloaded"), { status: 529 })]);
    const google = mockProvider("google", [good]);
    const { store, rows } = memoryStore();
    const gw = createGateway({ providers: { openai: openai.provider, google: google.provider }, store, pricing });
    const { raw } = await gw.generateStructured({ ...baseReq, feature: "beats.score" }, Scores);
    expect(raw.provider).toBe("google");
    expect(rows.map((r) => [r.provider, r.status])).toEqual([
      ["openai", "fallback"],
      ["google", "ok"],
    ]);
    expect(rows[0].error).toContain("overloaded");
  });

  it("retries once with a fix-your-JSON message before falling back", async () => {
    const openai = mockProvider("openai", ['{"result":[{"number":"one"}]}', good]);
    const { store, rows } = memoryStore();
    const gw = createGateway({ providers: { openai: openai.provider }, store, pricing });
    const { data } = await gw.generateStructured({ ...baseReq, feature: "beats.score" }, Scores);
    expect(data).toHaveLength(1);
    expect(rows.map((r) => r.status)).toEqual(["fallback", "ok"]);
    expect(rows[0].error).toMatch(/schema_invalid/);
    const fixMsg = openai.calls[1].messages.at(-1)!.content;
    expect(fixMsg).toMatch(/Fix your JSON to match this schema/);
    expect(rows[0].input_tokens).toBe(1000); // tokens of the bad attempt are still billed
  });

  it("throws LLM_SCHEMA_INVALID when every route returns bad JSON", async () => {
    const openai = mockProvider("openai", ["not json"]);
    const { store, rows } = memoryStore();
    const gw = createGateway({ providers: { openai: openai.provider }, store, pricing });
    const err = await gw.generateStructured({ ...baseReq, feature: "beats.score" }, Scores).catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe("LLM_SCHEMA_INVALID");
    expect(rows.map((r) => r.status)).toEqual(["fallback", "error"]);
  });

  it("NFC-normalises output strings", async () => {
    const decomposed = "e\u0301"; // é decomposed
    const anthropic = mockProvider("anthropic", [JSON.stringify({ title: `Caf${decomposed}` })]);
    const { store } = memoryStore();
    const gw = createGateway({ providers: { anthropic: anthropic.provider }, store, pricing });
    const { data } = await gw.generateStructured({ ...baseReq, feature: "bible.premise" }, z.object({ title: z.string() }));
    expect(data.title).toBe("Café");
  });
});

describe("gateway budget cap", () => {
  it("blocks calls once the monthly limit is reached", async () => {
    const openai = mockProvider("openai", [good]);
    const { store, rows } = memoryStore({ monthly_llm_budget_paise: 100 }, 100);
    const gw = createGateway({ providers: { openai: openai.provider }, store, pricing });
    const err = await gw.generateStructured({ ...baseReq, feature: "beats.score" }, Scores).catch((e) => e);
    expect(err.code).toBe("LLM_BUDGET_EXCEEDED");
    expect(err.httpStatus).toBe(402);
    expect(openai.calls).toHaveLength(0);
    expect(rows).toHaveLength(0);
  });

  it("allows calls under the cap and then blocks after spending crosses it", async () => {
    const openai = mockProvider("openai", [good]);
    const { store } = memoryStore({ monthly_llm_budget_paise: 100 }, 50);
    const gw = createGateway({ providers: { openai: openai.provider }, store, pricing });
    await gw.generateStructured({ ...baseReq, feature: "beats.score" }, Scores); // costs 62 → total 112
    const err = await gw.generateStructured({ ...baseReq, feature: "beats.score" }, Scores).catch((e) => e);
    expect(err.code).toBe("LLM_BUDGET_EXCEEDED");
  });

  it("defaults to ₹2,000 for trial workspaces", async () => {
    const openai = mockProvider("openai", [good]);
    const { store } = memoryStore({}, 200_000);
    const gw = createGateway({ providers: { openai: openai.provider }, store, pricing });
    await expect(gw.generate({ ...baseReq, feature: "beats.score" })).rejects.toMatchObject({ code: "LLM_BUDGET_EXCEEDED" });
  });
});

describe("gateway.generate", () => {
  it("logs error when the last route fails", async () => {
    const anthropic = mockProvider("anthropic", [new Error("boom")]);
    const { store, rows } = memoryStore();
    const gw = createGateway({ providers: { anthropic: anthropic.provider }, store, pricing });
    const err = await gw.generate({ ...baseReq, feature: "script.draft" }).catch((e) => e);
    expect(err.code).toBe("LLM_ALL_ROUTES_FAILED");
    expect(rows.map((r) => r.status)).toEqual(["error"]);
  });

  it("embeds through the embed.style route", async () => {
    const openai = mockProvider("openai", ["x"]);
    const { store, rows } = memoryStore();
    const gw = createGateway({ providers: { openai: openai.provider }, store, pricing });
    const v = await gw.embed(["नमस्ते"], { workspaceId: baseReq.workspaceId });
    expect(v[0]).toHaveLength(1536);
    expect(rows[0]).toMatchObject({ feature: "embed.style", model: "text-embedding-3-small", status: "ok" });
  });
});
