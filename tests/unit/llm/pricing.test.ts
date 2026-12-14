import { describe, expect, it } from "vitest";
import path from "node:path";
import { costPaise, loadPricing, parsePricing } from "@/lib/server/llm/pricing";
import { MODELS } from "@/lib/server/llm/routing";

describe("pricing", () => {
  const table = parsePricing(
    {
      models: [
        { provider: "sarvam", model: "sarvam-105b", input_per_million_inr: 10, output_per_million_inr: 25 },
        { provider: "anthropic", model: "claude-opus-5-5", input_per_million_usd: 4, output_per_million_usd: 20 },
      ],
    },
    88,
  );

  it("stores INR prices as paise", () => {
    expect(table[0].input_per_million_paise).toBe(1000);
    expect(table[0].output_per_million_paise).toBe(2500);
  });
  it("converts USD at the given rate", () => {
    expect(table[1].input_per_million_paise).toBe(4 * 88 * 100);
  });
  it("computes cost_paise = round(tokens * rate / 1e6)", () => {
    // 1M in + 1M out on Sarvam = ₹35 = 3500 paise
    expect(costPaise(table, "sarvam", "sarvam-105b", 1_000_000, 1_000_000)).toBe(3500);
    // 10k in, 2k out on Opus: 10k*35200/1e6 + 2k*176000/1e6 = 352 + 352 = 704
    expect(costPaise(table, "anthropic", "claude-opus-5-5", 10_000, 2_000)).toBe(704);
    expect(costPaise(table, "sarvam", "sarvam-105b", 1, 1)).toBe(0);
  });
  it("matches dated model variants by prefix and returns 0 for unknown models", () => {
    expect(costPaise(table, "anthropic", "claude-opus-5-5-preview", 1_000_000, 0)).toBe(35200);
    expect(costPaise(table, "openai", "unknown", 1_000_000, 1_000_000)).toBe(0);
  });
  it("the shipped config prices every default model", () => {
    const rows = loadPricing(88, path.join(process.cwd(), "config", "llm-pricing.json"));
    const models = rows.map((r) => r.model);
    for (const group of Object.values(MODELS)) for (const m of Object.values(group)) expect(models).toContain(m);
  });
});
