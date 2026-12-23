// Kept free of `server-only` so the worker and tests can import it. Never import from client code.
import { z } from "zod";

const required = z.string({ error: "is required" }).trim().min(1, "is required");
const optional = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v ? v : undefined));

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: required.pipe(z.url({ message: "must be a postgres URL" })),
  NEXT_PUBLIC_SUPABASE_URL: required.pipe(z.url()),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: required,
  SUPABASE_SERVICE_ROLE_KEY: required,
  R2_ACCOUNT_ID: required,
  R2_ACCESS_KEY_ID: required,
  R2_SECRET_ACCESS_KEY: required,
  R2_BUCKET: required,
  ANTHROPIC_API_KEY: required,
  OPENAI_API_KEY: required,
  GOOGLE_API_KEY: required,
  SARVAM_API_KEY: required,
  ELEVENLABS_API_KEY: optional,
  NAVANA_API_KEY: optional,
  NAVANA_TTS_URL: optional,
  NAVANA_VOICES: optional,
  /** Comma-separated emails allowed into /admin (platform staff). */
  PLATFORM_ADMIN_EMAILS: optional,
  ADMIN_EMAILS: optional,
  // Observability (Prompt 19): Sentry for the browser, log shipping (either service)
  NEXT_PUBLIC_SENTRY_DSN: optional,
  NEXT_PUBLIC_POSTHOG_HOST: optional,
  AXIOM_TOKEN: optional,
  AXIOM_DATASET: optional,
  BETTERSTACK_SOURCE_TOKEN: optional,
  BETTERSTACK_INGEST_HOST: optional,
  SYNC_API_KEY: optional,
  /** sync.so webhook signing secret (whsec_...); webhooks are refused without it in production. */
  SYNC_WEBHOOK_SECRET: optional,
  RESEND_API_KEY: optional,
  TAKEDOWN_ALERT_EMAIL: optional,
  BUSINESS_LEGAL_NAME: optional,
  BUSINESS_GSTIN: optional,
  BUSINESS_ADDRESS: optional,
  BUSINESS_STATE: optional,
  // Public tools and marketing (Prompt 18)
  TURNSTILE_SECRET_KEY: optional,
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: optional,
  PUBLIC_HASH_SALT: optional,
  FOUNDER_EMAIL: optional,
  CAL_LINK: optional,
  INVOICE_PREFIX: optional,
  TAKEDOWN_ALERT_WEBHOOK: optional,
  SLACK_WEBHOOK_URL: optional,
  RAZORPAY_KEY_ID: required,
  RAZORPAY_KEY_SECRET: required,
  RAZORPAY_WEBHOOK_SECRET: required,
  SENTRY_DSN: required,
  NEXT_PUBLIC_POSTHOG_KEY: required,
  APP_URL: required.pipe(z.url()),
  USD_INR_RATE: z.coerce.number().positive().default(88),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
});

export type Env = z.infer<typeof envSchema>;

export class EnvError extends Error {
  constructor(public readonly issues: string[]) {
    super(
      `Invalid environment configuration (${issues.length} problem${issues.length === 1 ? "" : "s"}):\n` +
        issues.map((i) => `  - ${i}`).join("\n") +
        "\nCopy .env.example to .env.local and fill in the missing values.",
    );
    this.name = "EnvError";
  }
}

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new EnvError(
      result.error.issues.map((i) => `${i.path.join(".") || "(root)"} ${i.message}`),
    );
  }
  return result.data;
}

/** Feature switches derived from optional keys. */
export function optionalFeatures(e: Env) {
  return {
    elevenlabs: Boolean(e.ELEVENLABS_API_KEY),
    navana: Boolean(e.NAVANA_API_KEY),
    lipsync: Boolean(e.SYNC_API_KEY),
    emailInvites: Boolean(e.RESEND_API_KEY),
  };
}
