import "server-only";
import { env } from "../env";
import { logger } from "../logger";
import { createGateway, type Gateway } from "./gateway";
import { loadPricing } from "./pricing";
import { anthropicProvider } from "./providers/anthropic";
import { googleProvider } from "./providers/google";
import { openaiProvider } from "./providers/openai";
import { sarvamProvider } from "./providers/sarvam";
import { dbUsageStore } from "./store";

export * from "./types";
export { createGateway, type Gateway } from "./gateway";
export { prompts } from "./promptRegistry";
export { resolveRoute, DEFAULT_ROUTES, MODELS } from "./routing";

let instance: Gateway | undefined;

/** The app-wide LLM gateway. All model calls go through this; never import vendor SDKs elsewhere. */
export function gateway(): Gateway {
  if (!instance) {
    const e = env();
    instance = createGateway({
      providers: {
        anthropic: anthropicProvider(e.ANTHROPIC_API_KEY),
        openai: openaiProvider(e.OPENAI_API_KEY),
        google: googleProvider(e.GOOGLE_API_KEY),
        sarvam: sarvamProvider(e.SARVAM_API_KEY),
      },
      store: dbUsageStore(),
      pricing: () => loadPricing(e.USD_INR_RATE),
      onError: (err, ctx) => logger.error({ err, ...ctx }, "llm gateway"),
    });
  }
  return instance;
}

/** Embeddings for style memory (1536 dims, OpenAI text-embedding-3-small by default). */
export function embed(texts: string[], ctx: { workspaceId: string; userId?: string }) {
  return gateway().embed(texts, ctx);
}
