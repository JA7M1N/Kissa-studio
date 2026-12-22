import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

const rowSchema = z
  .object({
    provider: z.string(),
    model: z.string(),
    per_1k_inr: z.number().nonnegative().optional(),
    per_1k_usd: z.number().nonnegative().optional(),
    verified_on: z.string().nullable().optional(),
    source: z.string().optional(),
  })
  .refine((r) => r.per_1k_inr !== undefined || r.per_1k_usd !== undefined, "each row needs per_1k_inr or per_1k_usd");

export interface TtsPriceRow {
  provider: string;
  model: string;
  per_1k_paise: number;
  verified_on: string | null;
}

export function parseTtsPricing(json: unknown, usdInrRate: number): TtsPriceRow[] {
  return z
    .object({ models: z.array(rowSchema) })
    .parse(json)
    .models.map((r) => ({
      provider: r.provider,
      model: r.model,
      per_1k_paise: r.per_1k_inr !== undefined ? r.per_1k_inr * 100 : (r.per_1k_usd ?? 0) * usdInrRate * 100,
      verified_on: r.verified_on ?? null,
    }));
}

/** Cost of `chars` characters, rounded up to a whole paisa. Unknown models cost 0. */
export function ttsCostPaise(table: TtsPriceRow[], provider: string, model: string, chars: number): number {
  const row = table.find((r) => r.provider === provider && r.model === model);
  return row ? Math.ceil((chars * row.per_1k_paise) / 1000) : 0;
}

let cache: { at: number; rate: number; rows: TtsPriceRow[] } | undefined;
export function loadTtsPricing(usdInrRate: number, file = path.join(process.cwd(), "config", "tts-pricing.json")): TtsPriceRow[] {
  if (cache && cache.rate === usdInrRate && Date.now() - cache.at < 5 * 60_000) return cache.rows;
  cache = { at: Date.now(), rate: usdInrRate, rows: parseTtsPricing(JSON.parse(readFileSync(file, "utf8")), usdInrRate) };
  return cache.rows;
}
