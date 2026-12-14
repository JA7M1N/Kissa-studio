/**
 * Live contract test. Skipped unless RUN_LIVE_LLM=1 (needs real keys in .env.local).
 *   RUN_LIVE_LLM=1 pnpm test tests/integration/llm-live
 */
import { describe, expect, it } from "vitest";
import { config } from "dotenv";
import { z } from "zod";
import { anthropicProvider } from "@/lib/server/llm/providers/anthropic";
import { openaiProvider } from "@/lib/server/llm/providers/openai";
import { googleProvider } from "@/lib/server/llm/providers/google";
import { sarvamProvider } from "@/lib/server/llm/providers/sarvam";
import { MODELS } from "@/lib/server/llm/routing";
import type { LLMProvider } from "@/lib/server/llm/types";

const live = process.env.RUN_LIVE_LLM === "1";
if (live) config({ path: ".env.local", quiet: true });

const cases: [string, () => LLMProvider, string][] = [
  ["anthropic", () => anthropicProvider(process.env.ANTHROPIC_API_KEY!, { effort: "low" }), MODELS.anthropic.fast],
  ["openai", () => openaiProvider(process.env.OPENAI_API_KEY!), MODELS.openai.fast],
  ["google", () => googleProvider(process.env.GOOGLE_API_KEY!), MODELS.google.fast],
  ["sarvam", () => sarvamProvider(process.env.SARVAM_API_KEY!), MODELS.sarvam.best],
];

describe.skipIf(!live)("live LLM providers", () => {
  for (const [name, make, model] of cases) {
    it(`${name} replies with JSON {"ok":true}`, async () => {
      const { data, raw } = await make().generateStructured(
        {
          feature: "hookcheck.public", model, maxTokens: 2000, workspaceId: "live", promptId: "live", promptVersion: "v1",
          messages: [{ role: "user", content: 'Reply with JSON {"ok":true}' }],
        },
        z.object({ ok: z.boolean() }),
      );
      expect(data.ok).toBe(true);
      expect(raw.inputTokens).toBeGreaterThan(0);
    }, 120_000);
  }
});
