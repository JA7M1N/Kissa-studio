import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

const rowSchema = z
  .object({
    provider: z.string(),
    model: z.string(),
    input_per_million_usd: z.number().nonnegative().optional(),
    output_per_million_usd: z.number().nonnegative().optional(),
    input_per_million_inr: z.number().nonnegative().optional(),
    output_per_million_inr: z.number().nonnegative().optional(),
    verified_on: z.string().nullable().optional(),
    source: z.string().optional(),
  })
  .refine(
    (r) =>
      (r.input_per_million_usd !== undefined && r.output_per_million_usd !== undefined) ||
      (r.input_per_million_inr !== undefined && r.output_per_million_inr !== undefined),
    "each row needs *_usd or *_inr input and output prices",
  );
const fileSchema = z.object({ models: z.array(rowSchema) });

export interface PriceRow {
  provider: string;
  model: string;
  input_per_million_paise: number;
  output_per_million_paise: number;
  verified_on: string | null;
}

/** Normalise a pricing file to paise per 1M tokens. */
export function parsePricing(json: unknown, usdInrRate: number): PriceRow[] {
  return fileSchema.parse(json).models.map((r) => {
    const toPaise = (usd?: number, inr?: number) =>
      inr !== undefined ? inr * 100 : (usd ?? 0) * usdInrRate * 100;
    return {
      provider: r.provider,
      model: r.model,
      input_per_million_paise: toPaise(r.input_per_million_usd, r.input_per_million_inr),
      output_per_million_paise: toPaise(r.output_per_million_usd, r.output_per_million_inr),
      verified_on: r.verified_on ?? null,
    };
  });
}

/** cost_paise = round(tokens * rate / 1e6), summed for input and output. Unknown models cost 0. */
export function costPaise(
  table: PriceRow[],
  provider: string,
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const row =
    table.find((r) => r.provider === provider && r.model === model) ??
    // Providers often return dated variants (e.g. "gpt-6.2-sol-2026-11-17"): match by prefix.
    table.find((r) => r.provider === provider && model.startsWith(r.model));
  if (!row) return 0;
  return Math.round(
    (inputTokens * row.input_per_million_paise) / 1e6 + (outputTokens * row.output_per_million_paise) / 1e6,
  );
}

const CACHE_MS = 5 * 60_000;
let cache: { at: number; rows: PriceRow[]; rate: number } | undefined;

/** Load /config/llm-pricing.json (cached 5 minutes so edits apply without a deploy). */
export function loadPricing(usdInrRate: number, file = path.join(process.cwd(), "config", "llm-pricing.json")): PriceRow[] {
  if (cache && cache.rate === usdInrRate && Date.now() - cache.at < CACHE_MS) return cache.rows;
  const rows = parsePricing(JSON.parse(readFileSync(file, "utf8")), usdInrRate);
  cache = { at: Date.now(), rows, rate: usdInrRate };
  return rows;
}
