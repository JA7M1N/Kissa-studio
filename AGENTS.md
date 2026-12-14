# Kissa Studio — project context

This block is the PROJECT CONTEXT from the build prompts, verbatim. Read it before any change.

```text
PROJECT: Kissa Studio — an AI writers' room + localization desk for Indian micro-drama
production houses, branded-content agencies and freelance writers.

FORMAT RULES (domain):
- Vertical 9:16 episodic micro-dramas. Episodes are 60–120 s (some platforms 30–60 s).
  Series have 45–100 episodes.
- Every episode has: a 3-second HOOK, then an ESCALATION or REVEAL, then a CLIFFHANGER.
- Episodes 1–10 are usually free. The PAYWALL is around episode 11 (configurable 8–12).
  The episode before the paywall needs the strongest "half-reveal" cliffhanger.
- The DROP-OFF ZONE is episodes 4–7: each needs a fresh twist or escalation.
- Trending genres: fantasy/action, underdog rise, prodigy, family bonds, revenge, CEO
  romance, couple drama (declining).
- Languages: hi (Devanagari), Hinglish (Roman or Devanagari, code-mix level), en-IN,
  then ta, te, kn, bn, mr, then ml, gu, pa, od. Dialect registers of Hindi: Bhojpuri,
  Haryanvi, Rajasthani.
- Known AI pitfall: LLMs write "bookish" South Indian dialogue. Always offer a
  colloquial register pass and human review.

STACK:
- Next.js 15 (App Router) + TypeScript (strict) + Tailwind + shadcn/ui
- Supabase: Postgres (Mumbai region), Auth, Storage, Realtime; Row Level Security on every table
- Drizzle ORM + drizzle-kit migrations; Zod for all input/output validation
- pgvector for style memory embeddings
- pg-boss (Postgres-backed job queue); worker process in /worker (Node + TypeScript)
- Object storage: Cloudflare R2 via S3 API (fallback: Supabase Storage); private buckets, signed URLs
- ffmpeg 6+ with libass, plus Noto Sans/Serif fonts for Devanagari, Tamil, Telugu,
  Kannada, Malayalam, Bengali, Gujarati, Gurmukhi, Oriya, in the worker Docker image
- PDF: headless Chromium (Playwright) HTML-to-PDF (correct Indic shaping). Excel: exceljs.
- Editor: TipTap (ProseMirror) with custom script nodes
- Payments: Razorpay. Analytics: PostHog. Errors: Sentry.
- Tests: Vitest (unit/integration), Playwright (e2e). Package manager: pnpm.

CONVENTIONS:
- Monorepo-lite: /app (Next.js routes), /lib (shared code), /worker (job processors),
  /db (schema + migrations), /prompts (versioned prompt templates), /tests.
- Server-only code in /lib/server/**; never import vendor SDKs into client components.
- All DB access via Drizzle in server code; RLS is still enforced (defence in depth).
- Every mutation: Zod-validate input, check workspace role, write audit_log.
- Long tasks (> 10 s) ALWAYS go to pg-boss jobs; the UI polls /api/jobs/:id or uses Realtime.
- Money: store INR as integer paise. Durations: integer milliseconds. Times: timestamptz UTC.
- Text: normalise all user and LLM text to Unicode NFC. Count characters with
  Intl.Segmenter (graphemes), never .length, for limits shown to users.
  Preserve ZWJ/ZWNJ (U+200D/U+200C).
- IDs: uuid v7 (or gen_random_uuid()). Soft-delete with deleted_at where noted.
- Errors: typed AppError(code, message, httpStatus); API returns {error:{code,message}}.
- Feature flags in workspace.settings.flags (jsonb).
- Write tests with each feature. Run `pnpm lint && pnpm typecheck && pnpm test` before finishing.

ROLES: owner, admin, head_writer, writer, localization, reviewer (client, comment-only), viewer.

CORE DATA MODEL (summary — full schema is in /db/schema.ts):
workspaces, members, platform_profiles, series, bibles, characters, glossary_terms,
episodes (beat jsonb, scores jsonb), script_versions (content jsonb blocks),
comments, evaluations, style_samples (embedding vector), consent_records,
localizations, translated_lines, voices, voice_castings, media_assets, dub_jobs,
lipsync_jobs, compliance_manifests, takedown_requests, llm_calls, credit_ledger,
subscriptions, invoices, audit_log.

SCRIPT CONTENT MODEL (script_versions.content):
{ "blocks": [
  { "id": "b1", "type": "scene", "text": "INT. HAVELI COURTYARD - NIGHT" },
  { "id": "b2", "type": "action", "text": "..." },
  { "id": "b3", "type": "dialogue", "character_id": "uuid", "character": "Meera",
    "parenthetical": "[whispers]", "text": "...", "est_ms": 2400 },
  { "id": "b4", "type": "onscreen_text", "text": "..." },
  { "id": "b5", "type": "hook_marker" }, { "id": "b6", "type": "cliffhanger_marker" }
], "language": "hi", "script": "Deva", "est_total_ms": 92000 }

LLM PROVIDER ABSTRACTION (/lib/server/llm):
- interface LLMProvider { id: 'anthropic'|'openai'|'google'|'sarvam';
    generate(req: GenerateRequest): Promise<GenerateResult>;
    generateStructured<T>(req, zodSchema): Promise<{data:T, raw:GenerateResult}>;
    embed?(texts: string[]): Promise<number[][]> }
- GenerateRequest { feature: FeatureKey; messages; system?; maxTokens; temperature;
    jsonMode?; workspaceId; userId?; promptId; promptVersion }
- Router: resolve(feature, language) -> ordered [ {provider, model} ] from
  /lib/server/llm/routing.ts (overridable per workspace in settings.routing).
- Every call logs to llm_calls with tokens, cost_inr_paise, latency, status.
  Budget caps per workspace per month; fail closed with a clear error.
- Prompts live in /prompts/<feature>/<version>.md with front-matter
  (id, version, model_hints, output_schema). Never inline prompts in route handlers.

COMPLIANCE (India IT Amendment Rules 2026): AI-generated or AI-voiced media must carry a
visible label and persistent metadata; consent records are required for any cloned voice
or likeness; there is a 2-hour takedown workflow for deepfake complaints.
Customer owns all inputs and outputs. No training on customer data without opt-in.
```
