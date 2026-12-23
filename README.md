# Kissa Studio

AI writers' room and localization desk for Indian micro-drama studios. This repo holds
Phase A (Foundation, build prompts 1–4) and the writers' room features listed under
[Build progress](#build-progress). Product context for agents is in [`CLAUDE.md`](./CLAUDE.md).

## Stack

Next.js 15 (App Router, TypeScript strict, Tailwind v4, shadcn/ui) · Supabase (Postgres in
Mumbai, Auth, Storage, Realtime) · Drizzle ORM + drizzle-kit · Zod · pgvector · pg-boss worker ·
Vitest + Playwright · pnpm.

## Layout

| Path | What |
|---|---|
| `app/` | Routes. `(app)/` is the signed-in area (`/w/[slug]`, `/onboarding`). |
| `lib/` | Client-safe code (`text.ts` Unicode utils, `authz.ts` roles/capabilities). |
| `lib/server/` | Server-only code (`import "server-only"`): env, db, jobs, authz, audit, workspaces, `llm/`. |
| `db/` | `schema.ts`, `types.ts`, `migrations/`, `migrate.ts`, `seed.ts`. |
| `prompts/` | Versioned prompt templates: `prompts/<feature>/v<N>.md` with YAML front-matter. |
| `config/llm-pricing.json` | Per-model prices for cost logging (editable without deploy). |
| `worker/` | pg-boss job processors (`pnpm worker`). |
| `tests/` | `unit/`, `integration/` (need Postgres), `e2e/` (Playwright + Supabase). |

## Setup

1. **Node 22 + pnpm 10**: `corepack enable && pnpm install`.
2. **Supabase project** (region `ap-south-1` Mumbai). In Auth → Providers enable Email (magic
   link), Phone (SMS provider such as MSG91/Twilio) and Google. Add
   `http://localhost:3000/auth/callback` (and your prod URL) to the redirect allow-list.
   Enable the `vector` extension (Database → Extensions) or let the first migration do it.
3. **Environment**: `cp .env.example .env.local` and fill it in. The web server and worker refuse
   to start and list every missing variable if a required key is absent.
4. **Migrate and seed**:
   ```bash
   pnpm db:migrate          # applies db/migrations (extensions, schema, auth FKs, RLS)
   SEED_EMAIL=you@studio.in pnpm db:seed   # Demo Studio + owner + 2 platform profiles (idempotent)
   ```
   After changing `db/schema.ts`: `pnpm db:generate` then `pnpm db:migrate`.
5. **Run** in two terminals:
   ```bash
   pnpm dev       # http://localhost:3000
   pnpm worker    # job worker (watch mode)
   ```
6. **Check**: `curl localhost:3000/api/health` → `{"ok":true,"db":true,"queue":true}`.
   `pnpm jobs:ping` enqueues `health.ping` and prints a job id; `GET /api/jobs/<id>` (signed in; workspace jobs are visible only to members)
   → `{"state":"completed","progress":100,"output":{"ok":true},"error":null}`.

### Local Postgres without Supabase

Migrations create a minimal `auth` schema, `auth.uid()` and the `anon`/`authenticated`/
`service_role` roles when they don't exist, so schema, RLS and service tests run on plain
Postgres 16 with pgvector. Sign-in itself needs Supabase (`supabase start` works too).

## Tests

```bash
pnpm lint && pnpm typecheck && pnpm test
```

* Integration tests use `TEST_DATABASE_URL` (put it in `.env.test.local`); they are skipped
  when it is unset. They wipe that database, so never point it at real data.
* `RUN_LIVE_LLM=1 pnpm test tests/integration/llm-live` calls each real provider with a
  tiny prompt (needs real keys in `.env.local`).
* `E2E_SUPABASE=1 pnpm test:e2e` runs sign-up → workspace → invite → accept against Supabase.

## Key decisions

* **Auth & roles**: Supabase Auth (magic link, Google, phone OTP). The server checks roles in
  code (`lib/server/authz.ts`, `lib/authz.ts` capability map) and writes `audit_log` for every
  membership change. RLS (`db/migrations/0003_rls.sql`) gives members read-only access to their
  own workspace's rows; all writes go through the server. Non-members get 404, members without
  a capability get 403.
* **LLM gateway** (`lib/server/llm`): one entry point (`gateway()`) for Claude, GPT, Gemini and
  Sarvam. Routes per feature and language live in `routing.ts` and can be overridden per
  workspace (`settings.routing`). Each call is budget-checked (default ₹2,000/month for trial),
  falls back across providers, retries once with a "fix your JSON" message on schema failures,
  NFC-normalises output and logs every attempt to `llm_calls` with cost in paise. Vendor SDKs
  are only imported inside `lib/server/llm` (a unit test enforces this).
* **Model names and prices** were checked on 14 Dec 2026 and live in `routing.ts` and
  `config/llm-pricing.json`. Sarvam and Gemini Flash prices are introductory until 31 Dec 2026;
  `text-embedding-3-small` price is marked unverified.
* **Claude 5 family** rejects sampling parameters, so the Anthropic adapter never sends
  `temperature`; it uses `output_config.effort` and native JSON-schema output instead.

## Build progress

| Prompt | Feature | Where |
|---|---|---|
| 1–4 | Foundation: scaffold, schema, auth/RLS, LLM gateway | see above |
| 5 | Series + Series Bible Builder | `/w/[slug]/series`, `lib/server/{series,bible}.ts`, `prompts/bible.*`, job `bible.generate` |
| 6 | Style memory | `/w/[slug]/settings/style-memory`, `lib/server/style.ts`, `lib/style/chunker.ts`, jobs `style.ingest`, `style.revoke` |
| 7 | Beat planner, retention curve, paywall planner | `/w/[slug]/series/[id]/beats`, `lib/server/beats.ts`, `lib/beats/rules.ts`, jobs `beats.generate`, `beats.score` |

### Series Bible Builder (prompt 5)

* Create a series at `/w/[slug]/series/new` (concept in any language, genre + trope cards from
  `lib/tropes.ts`, language and register controls, platform profile, content rules, optional
  "adapt from format"). Regional languages (ta, te, kn, bn, mr) need the workspace flag
  `settings.flags.regional_v1 = true`.
* The bible chain (premise → characters → world_arc → twists → glossary → consistency) runs as the
  pg-boss job `bible.generate`. Locked sections are skipped, and the lock is re-checked under a row
  lock before each save, so a locked section is never overwritten. Each step logs to `llm_calls`.
* Saving (by a person or the chain) mirrors characters and glossary into their tables. A character
  removed from the bible is deleted unless a voice is cast for it.
* "Apply fix" on a consistency issue regenerates the named section with the fix as its instruction.

### Style memory (prompt 6)

* Each upload batch first records a `consent_records` row (type `style_corpus`, workspace-only).
  Files (PDF, DOCX, Fountain, TXT; 20 MB, 50 per batch) go straight to R2 with presigned PUT URLs.
  **R2 needs a CORS rule** allowing `PUT` from your app origin with the `Content-Type` header.
* `style.ingest` extracts text (unpdf, mammoth, a Fountain cleaner), splits scenes, packs
  300–800-grapheme chunks from whole paragraphs and lines, classifies 20 chunks per cheap LLM call
  (`prompts/style.classify`), embeds them (1536-d) and stores `style_samples`.
* `retrieveStyleExamples()` (in `lib/server/style.ts`) filters by workspace and language, skips
  revoked consents, ranks by cosine similarity with a small genre/scene-type boost and truncates to
  600 graphemes. Later prompts (script drafting) use it.
* Revoking a consent hides its samples immediately; the `style.revoke` job then deletes the samples
  and files and writes `audit_log`.

### Beat planner (prompt 7)

* `beats.generate` job: `beats.allocate` (acts + fixed anchors, which the code enforces: eps 1–3
  setup, 4–7 drop-off guard, paywall−1 half-reveal, last ep finale), then `beats.generate` in
  batches of 10 with a rolling summary and the last cliffhanger types, then `beats.score` in
  batches of 15. Beats live in `episodes.beat`, scores in `episodes.scores`.
* Deterministic checks in `lib/beats/rules.ts` (repeated cliffhanger types, drop-off novelty,
  paywall strongest, character absence, twists without setup) run on every load and again in the
  browser when the paywall episode changes.
* "Fix" only proposes a beat (`POST /api/w/[slug]/episodes/[eid]/beat/fix`); nothing changes until
  the user accepts the diff. Editing a beat marks its scores stale.
* The paywall planner stores a per-series override (8–12) in `series.paywall_override`.

### Script generator (prompt 8)

- Episodes page `/w/:slug/series/:id/episodes`: status, version, estimated length and continuity flags per episode; generate one draft or select several for a batch.
- `POST /api/w/:slug/series/:id/episodes/draft {episode_ids}` enqueues `script.draft` (one episode) or `script.batch` (several, drafted one at a time in episode order so each sees the previous summaries). Writers can generate only episodes assigned to them; head writers and above any.
- Pipeline (`lib/server/scripts.ts`): context (beat, cast with speech styles and catchphrases, glossary, last 3 episode summaries, up to 3 style-memory examples when the workspace has samples in that language) → `script.draft` → wrong-script check (retry once if more than 20% of dialogue letters are in the wrong script; English words are allowed up to 40%) → hook/cliffhanger markers ensured → length guard (graphemes ÷ chars-per-second, 2 s per action block; up to two tighten/expand rewrites when outside the range by more than 15%) → colloquial register pass for ta/te/kn/ml/bn/mr or a Hindi dialect (Sarvam route; rejected if dialogue length changes by more than 10%) → continuity check (stored, not applied) → ≤120-word summary into `episodes.summary` → new `script_versions` row.
- Speaking rate defaults to 14 graphemes/s; override per language in `workspace.settings.speech_rates` (e.g. `{"hi": 13}`) until TTS calibrates it.
- Indic text renders with Noto Sans per script (`app/fonts.ts`, `.script-<Script>` classes, `components/app/script-text.tsx` sets `lang`).

### Script editor (prompt 9)

- `/w/:slug/series/:id/episodes/:eid`: TipTap editor with script nodes (`components/script-editor`). Tab cycles block type, Enter after a dialogue line starts the other speaker's line, `@` opens the character picker. Editor JSON ⇄ script content in `lib/script/convert.ts`.
- Hindi input: the OS keyboard/IME is primary; an optional "Translit" toggle (off by default) turns Roman words into Devanagari as you type (`lib/script/translit.ts`).
- Sidebar: beat, live length bar against the target range, hook/cliffhanger checks, characters, glossary, comments.
- Versions: local autosave every 10 s (browser storage) and explicit "Save version". `ai_share_pct` = share of graphemes unchanged from the last AI version (grapheme-level diff-match-patch, `lib/script/diff.ts`). History drawer: label milestones, word-level side-by-side diff, restore (always a new version).
- AI on selection: punchier, more colloquial, shorter, stronger cliffhanger or a custom instruction; shown as a suggestion to accept or reject.
- Comments on a selection (block id + quote), replies, resolve, @mentions → `notifications` (bell in the header). Reviewers comment but cannot edit.
- Workflow: Submit for review → Approve (sets the approved version, read-only) or Request changes; Reopen is audited.
- Client review links: `POST /api/w/:slug/series/:id/review-links {expires_in_days, episodes}` returns a one-time token (stored hashed). `/r/:token` shows approved scripts with a viewer watermark; guests comment with name + email. Expired or revoked links answer 410.
- One editor at a time: a soft lock (`episodes.edit_lock_user`, 60 s heartbeat, takeover audited) plus Supabase Realtime presence on `episode:<id>`.

### Script Doctor (prompt 10)

- Rubric v1 (`lib/eval/rubric.ts`): hook, escalation, cliffhanger, pacing/length, character consistency, dialogue register, continuity, arc fit, producibility, content safety. Overall = weighted mean.
- "Run Script Doctor" in the editor sidebar enqueues `eval.episode`. The judge avoids the provider that drafted the script (the last `script.draft` call in `llm_calls` before the last AI version) through `avoidProviders` in the gateway; that provider stays as a last fallback. Results: score bars, top 3 fixes, line comments marked in the editor; Accept applies the suggested line as a new `mixed` version, Dismiss closes it.
- Series health (`eval.series`) on the episodes page: retention risks, pacing, paywall, character arcs, genre fit.
- Calibration at `/w/:slug/settings/evaluator` (head writer and above): score evaluated episodes on the same rubric (stored with `model = 'human'`); Compare shows agreement (|human − model| ≤ 1) per dimension and overall against the 70% target.
- `hookCheckPublic()` (cheap route, hook + cliffhanger + 3 fixes, nothing stored) is ready for the public Hook Checker in prompt 18.

### Exports (prompt 11)

- Episodes page → Exports: PDF script, Fountain, Excel production sheet, JSON (for AI-video tools) or the writers' package ZIP (all four + `manifest.json` with versions and AI share per episode). Approved versions only by default, or latest drafts; any episode range.
- Every export is a worker job (`export.run`) that uploads to object storage and creates a `media_assets` row with `ai_assisted: true`; downloads are signed URLs valid for one hour; every export is audited.
- PDF (`worker/exports/pdf.ts`): escaped HTML printed by headless Chromium (Playwright). Noto fonts for the scripts actually used are embedded as base64 `@font-face`, so conjuncts shape correctly on any machine. Title page with credited writers (authors of human/mixed versions, editable), studio, date and the AI-assisted drafting line (editable); optional watermark and beat-summary page; HOOK / CLIFFHANGER labels in the margin. The HTML is a plain template, not React SSR: the worker runs with the `react-server` condition, where `react-dom/server` is unavailable.
- Fountain (`lib/exports/fountain.ts`): Indic character names are forced with `@`, non-INT/EXT headings with `.`, on-screen text and markers as notes. Golden files in `tests/fixtures/exports` (`UPDATE_GOLDEN=1` to refresh).
- Excel (`worker/exports/xlsx.ts`): Episodes, By Location (for 2-day shoot planning), By Actor, Shot List, Props & Wardrobe; frozen headers, filters, Nirmala UI font.
- Shot lists (`export.shotlist`, cheap model) are generated on request and cached on the script version.
- Local PDF tests need Chromium: in this repo's dev container use `CHROMIUM_PATH=/opt/pw-browsers/chromium pnpm test`; CI installs it with `playwright install --with-deps chromium`. The worker image installs it too.

### Localization and subtitles (prompt 12)

- Episodes page → Localization: pick a target language; every dialogue and on-screen line of approved episodes becomes a `translated_lines` row and each episode gets a `loc.translate` job.
- Translation (`lib/server/localization.ts`): glossary terms and character names are swapped for `⟦Gn⟧` placeholders before translation (`lib/loc/glossary.ts`) and restored afterwards. Names and do-not-translate terms are transliterated once (Sarvam transliterate goes Indic → Roman → target, since it doesn't do Indic → Indic) and kept in `localizations.name_map`, so every episode uses the same spelling.
- Machine translation is Sarvam Translate (`mayura:v1`, modern-colloquial mode, speaker gender from the character). Each call is logged in `llm_calls` at ₹2 per 1,000 characters (Sarvam's price on 2026-12-23) and counts toward the monthly budget. If Sarvam fails, or the workspace routes `loc.translate` to an LLM, the rest of the episode is translated scene by scene through `prompts/loc.translate/v1.md`.
- Flags (`lib/loc/flags.ts`): longer than 125% of the source (dubbing won't fit; `settings.loc_length_ratio`), glossary term missing, wrong script, empty.
- Review desk at `/w/:slug/series/:id/localize/:lang`: source | target, flagged first, J/K to move, A approve, E edit, notes per line, progress bar, one-click "approve all unflagged" per episode.
- Subtitles (`lib/loc/srt.ts`): max 2 lines, 42 graphemes per line for Roman and 36 for Indic scripts (`settings.subtitle_line_limits`), 1–6 s per cue, reading speed 17 graphemes/s (20 for English, `settings.reading_speeds`), breaks at word boundaries and never inside a grapheme. Timing is estimated from `est_ms` until dub timings exist (prompt 14). Options: Roman script, speaker names, UTF-8 BOM, CRLF. The export (`loc.srt`) is a ZIP with an `.srt` and a libass `.ass` sidecar per episode; "Preview and check" shows validator errors.

### Voices, casting and consent (prompt 13)

- TTS adapters in `lib/server/tts` (each logs to `tts_calls` with cost from `config/tts-pricing.json`, verified 2026-12-23):
  - Sarvam Bulbul (`bulbul:v3` ₹3 per 1K chars, `bulbul:v4-flash` ₹2, instant clone ₹2): 37 v3 speakers, all 11 languages, 48 kHz WAV. Cloned voices (`svc-…`) synthesise through `/voices/clone`.
  - ElevenLabs (optional key): `/v2/voices`, `wav_48000` (needs a Pro plan), $0.08 / $0.04 per 1K chars.
  - Navana Bodhi (optional): no public TTS API docs were found, so the adapter only runs with `NAVANA_TTS_URL` and an assumed contract; confirm with Navana first.
- Library: `pnpm voices:sync [hi,ta,…]` (or "Sync vendors" at `/admin/voices`) adds vendor voices as global rows and keeps existing tags. `/admin/voices` (emails in `PLATFORM_ADMIN_EMAILS`) tags the 8 axes and generates a 10-second sample per voice (`voice.sample` job, standard line per language in `lib/loc/sample-lines.ts`).
- Casting (`lib/loc/casting.ts`): each character gets a voice profile once (`loc.voice_profile`, cheap model, `voice.profiles` job); voices are ranked by weighted attribute match, a gender mismatch rules a voice out, and the first four characters (bible order) never share a voice. UI at `/w/:slug/series/:id/localize/:lang/cast`: three suggestions per character, play the sample or the character's first real line, choose, lock.
- Consent register at `/w/:slug/settings/consent` (owner/admin): type, subject, scope (languages, series, uses, territory, expiry) and the signed document. Templates in English and Hindi: `templates/consent/*.md`, rendered to `public/templates/consent-*.pdf` with `pnpm consent:templates`.
- Revoking a consent deactivates its cloned voices, unlocks castings on them, flags media whose `metadata.voice_ids` include them (`flagged_consent_revoked`), audits and notifies owners and admins. Style-corpus consents still go through the style purge job.
- Cloning (flag `voice_cloning`, off by default) needs a voice consent with use `clone_voice` that covers the language and series. A database trigger enforces the same rule on every insert or re-activation of a cloned voice.

### Dubbing (prompt 14)

- Inputs per episode (QA page → Source media, presigned PUT to R2, probed by the `media.probe` job): the edited video, an M&E track or the original full mix, and an SRT of the original dialogue for timing. With no video the dub is **script-first**: lines are laid out one after another (250 ms gaps). Speech-to-text alignment (flag `stt_alignment`) is not built yet; video mode needs the SRT.
- `dub.episode` (`worker/dub/run.ts`) needs every dialogue line approved and every speaking character cast with an active voice. Then:
  - **TTS**: each line is synthesised with its cast voice, with action tags stripped. Audio is cached in storage by hash(provider, voice, language, text, take), so re-runs never call the vendor or charge twice.
  - **Timing fit (video mode)**: the slot is the cue length plus 200 ms, never running into the next cue. Lines that are up to 1.15x too long get pitch-preserving `atempo`. Longer lines are rephrased shorter by `loc.rephrase_fit` (up to two tries), then sped up to the 1.15x cap and flagged `overflow`. Rephrased text is written back to the translation.
  - **Mix**: the dialogue stem (`adelay` + `amix`) is mixed over the M&E with sidechain ducking and `loudnorm` to -16 LUFS. With only the original mix, that mix is ducked heavily and a bleed warning is logged. The result is muxed into the video (copy video, AAC 192k).
  - **SRT** is re-timed from the actual line placements.
  - **Outputs**: assets `dialogue_stem`, `mix`, `video` and `srt` (metadata `ai_generated`, `voice_ids`, `dub_job_id`), plus a `dub_jobs` row with vendor cost and per-line logs (ratio, tempo, rephrases, cache, flags).
  - **Bookkeeping**: `settings.speech_rates[lang]` gets a rolling update, and the credit `reserve`/`commit` stubs run (`lib/server/credits.ts`, wired in prompt 17). `finalizeMedia()` is the hook for the compliance label in prompt 16.
- "Dub all approved episodes" enqueues one job per fully approved episode in a pg-boss group per workspace (`groupConcurrency: 2`).
- QA page `/w/:slug/series/:id/localize/:lang/qa/:episodeId`: player with a WebVTT subtitle track, per-line flags, "another take" or edit-and-regenerate, and "Approve episode".
- ffmpeg calls live in `worker/lib/ffmpeg.ts` (timeouts, stderr capture). CI installs ffmpeg for the end-to-end dub test.

### Lip-sync, beta (prompt 15)

Behind the `lipsync_beta` workspace flag, on the dub QA page of an episode that was dubbed from an uploaded video.

- Mark close-up segments by hand (1–30 s each) or press **Suggest close-ups** (uses the cached shot list from Exports: CU/MCU/ECU shots mapped to dub line timings). The price is shown before anything is sent.
- The worker cuts each segment frame-accurately (video + the dubbed audio), uploads it to private storage and submits it to sync.so (`/v2/generate`, model `lipsync-2-pro` by default) with an idempotency key per segment.
- Results arrive at `POST /api/webhooks/sync` (Sync-Signature HMAC, required whenever `SYNC_WEBHOOK_SECRET` is set and refused in production without it; redeliveries are no-ops), with polling as a fallback for up to about 2 hours.
- Results are conformed to the exact frame count, size and fps of the source and spliced back with the full dub mix, so the episode length never changes. Reject a segment to restore the original cut there.
- Cost: vendor cost is output frames × the per-frame rate in `config/lipsync-pricing.json`; credits are charged only for segments that were lip-synced and kept, and released when nothing succeeds.

Env: `SYNC_API_KEY`, `SYNC_WEBHOOK_SECRET`, and `APP_URL` reachable by sync.so for webhooks.

### Compliance (prompt 16)

Product behaviour for the India IT Amendment Rules 2026, not legal advice (TODO: legal review of label wording, metadata and the takedown flow).

- **Finaliser** (`worker/lib/finalize.ts`), the last step of every dub and lip-sync: a cloned voice needs a valid, non-revoked consent covering the language and series (`CONSENT_MISSING` otherwise); videos get a visible label (bilingual by default, from the platform profile's `delivery_spec.label`, burned in with libass so Devanagari shapes correctly); MP4s carry `kissa_*` tags (`ffprobe -show_format -print_format json out.mp4 | jq .format.tags`), WAVs an ICMT comment and BWF bext, SRTs a `<name>.provenance.json` sidecar; the output is verified with ffprobe and a `compliance_manifests` row is written with the sha256.
- **Declaration**: dubbing, lip-sync and delivery packages are refused without the exporter's AI-content declaration, which is stored in each manifest.
- **Delivery package** (review desk, "Delivery package"): one ZIP per language with MP4s (lip-synced when available), stems, SRTs, provenance JSONs, `manifest.json` and `consent_summary.pdf` (no contact details). Media made before labelling is left out and listed.
- **Takedowns**: public `/report` (no login) creates a request with a 2-hour SLA and alerts on-call at once (`TAKEDOWN_ALERT_EMAIL` via Resend, `TAKEDOWN_ALERT_WEBHOOK` for a WhatsApp/SMS bridge, optional `SLACK_WEBHOOK_URL`). `/admin/takedowns` (platform admins) sorts by deadline with a countdown; "Disable asset" blocks downloads (410) and moves the object to a fresh key so issued signed URLs die. A cron job re-alerts every 15 minutes inside the last 30 minutes.
- **Audit**: Settings → Audit log for owners and admins, with filters and CSV export.
- C2PA signing: interface stub only (flag `c2pa`).

### Billing (prompt 17)

- **Plans** live in `config/plans.json` (blueprint recommendations, excl. 18% GST; edit freely). `lib/billing/plans.ts` turns a workspace into entitlements (seats, active series, languages, features, included minutes). New workspaces get a 14-day trial with Studio features and 10 minutes; an expired trial without a plan falls back to free. Limits are enforced in the API with `PLAN_LIMIT` (402): series creation, languages, invites, localization, lip-sync, style memory and review links.
- **Razorpay**: `pnpm razorpay:setup` creates GST-inclusive plans (per seat for Studio) and writes `config/razorpay-plans.json`. The billing page opens Checkout.js (UPI, cards, netbanking); seat changes update the subscription quantity; cancel happens at period end. Webhooks at `POST /api/webhooks/razorpay` are signature-checked and idempotent per `x-razorpay-event-id` (table `webhook_events`); grants and invoices are also unique per payment, so a re-sent event never double-grants.
- **Credits** (`lib/server/credits.ts`): 1 credit-minute = 1 minute of AI dubbing in one language; subtitles cost ⅓, human-QA dubbing 2.67×, lip-sync 6.67×. Usage is billed per finished minute per language, rounded up to 6 s. Jobs hold credits while they run (`credit_reservations`), commit what finished and release on failure; dubbing and lip-sync are refused when the balance is short. Included minutes are lots that expire at period end (hourly `credits.expire`), used before bought credits.
- **Invoices**: one per payment with the GST split (CGST+SGST when the customer's GSTIN or billing state matches `BUSINESS_STATE`, else IGST), numbered `KS/<FY>/000001`, rendered to PDF by the worker and emailed to the invoice email.

Env: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `BUSINESS_LEGAL_NAME`, `BUSINESS_GSTIN`, `BUSINESS_ADDRESS`, `BUSINESS_STATE`, optional `INVOICE_PREFIX`.

### Onboarding, Hook Checker and landing (prompt 18)

- **Checklist** on the workspace home (`settings.onboarding`): platform profile → series → bible → scored beat map → episode 1 draft → invite (+ style scripts and a localization on Studio plans). Each step is computed from real data and its first-done time is kept, for activation metrics. **Load sample series** builds a full Hinglish demo (bible, 12 scored episodes, drafted ep 1) from `lib/sample/` with no model calls; it doesn't use a plan slot or tick the user's own steps.
- **Platform profiles** at Settings → Platform profiles with presets (Standard 90 s × 60, paywall 11; Short 45 s × 80, paywall 10; Branded 60 s × 10, no paywall) or custom.
- **Hindi UI**: `next-intl` with `messages/en.json` and `messages/hi.json` (navigation, onboarding, errors, public pages). Switcher in the header; the choice is a `NEXT_LOCALE` cookie. Scripts keep their own language.
- **Hook Checker** at `/hook-checker` (no login): one episode up to 2,500 graphemes, language, episode and paywall position → hook and cliffhanger scores and 3 fixes (`prompts/hookcheck.public/v2.md`). 5 checks a day per IP and per device cookie (`public_usage`, IPs stored hashed), Cloudflare Turnstile when keys are set, usage billed to an internal `kissa-public-tools` workspace with its own budget cap. Script text and fixes are deleted after 24 hours by the hourly `public.purge` job; scores and language stay. Result pages have a share card (`next/og`).
- **Landing** at `/` and `/hi` (static): hero, problem, how it works, format features, languages, compliance, writer credit, pricing generated from `config/plans.json`, FAQ, demo form (`leads` table, emailed to `FOUNDER_EMAIL`) and `CAL_LINK`. `sitemap.xml` and `robots.txt` included. Screenshots are an HTML placeholder until real ones exist.

Env: `TURNSTILE_SECRET_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `PUBLIC_HASH_SALT`, `FOUNDER_EMAIL`, `CAL_LINK`.

### Analytics, observability and admin (prompt 19)

- **PostHog**: server-side events via `lib/server/analytics.ts`, grouped by workspace (`groups: {workspace}`). Most events come from audit actions (series_created, bible_generated, beats_generated, episode_drafted/submitted, doctor_run, suggestion_accepted, export_created, localization_started, line_approved/edited, dub_completed, lipsync_completed, credits_purchased, plan_changed); episode_approved (revision_count, ai_share_pct), beat_fix_accepted/rejected and hookcheck_used are sent directly. Properties are filtered to short scalars with safe names, so script text can't be sent. The browser only sends page views (autocapture and recordings off).
- **Cost per series**: `llm_calls.series_id` and `tts_calls.series_id`, filled from the worker job's series (via `AsyncLocalStorage`) or `GenerateRequest.seriesId`.
- **KPIs** at `/admin/kpis`, from SQL views (`kpi_*`, migration 0014): activation (median sign-up → first scored beat map), AI drafts approved in one round, translated lines accepted unedited, evaluator agreement, minutes dubbed and series per workspace, AI cost per series, vendor cost and revenue per dubbed minute, gross margin, manifest coverage and takedown SLA.
- **Sentry** for Next.js (`instrumentation.ts`, `instrumentation-client.ts`) and the worker (tagged with the job name). **Logs** go to Axiom or Better Stack when their env is set.
- **Admin console** `/admin` (only `ADMIN_EMAILS`; everyone else gets 404): workspaces with plan/seats/usage/balance, read-only workspace view (audited in that workspace's log), grant credits with a reason, feature flags, routing overrides, pricing viewer, voices, takedowns; `/admin/jobs` shows queue depth, failures (with Retry) and average duration.
- **Daily digest** (`admin.digest`, 09:00 IST) to `FOUNDER_EMAIL`: sign-ups, paid conversions, failed jobs, AI spend vs revenue, open takedowns.

Env: `ADMIN_EMAILS`, `NEXT_PUBLIC_POSTHOG_HOST`, `NEXT_PUBLIC_SENTRY_DSN`, optional `AXIOM_TOKEN` + `AXIOM_DATASET` or `BETTERSTACK_SOURCE_TOKEN` + `BETTERSTACK_INGEST_HOST`.

### Deployment and hardening (prompt 20)

- Deploy: `docs/deployment.md` (Vercel `bom1` for web, Fly.io `bom` for workers with `jobs` and `media` process groups, CI-gated migrations with a manual production approval). The deploy and weekly restore-test workflows do nothing until the repository variable `DEPLOY_ENABLED` is `true` and the environment secrets exist.
- Operations: `docs/runbook.md` (deploy, rollback, key rotation, vendor outage, takedown on-call, restore, incident template). Launch gates: `docs/launch-checklist.md`. Vendors and data flows: `docs/subprocessors.md`.
- Security: CSP and other headers in `lib/security-headers.ts`; AI rate limits per user and workspace (`lib/server/rate-limit.ts`, on every AI job and synchronous AI call); signed URLs capped at 1 hour; `pnpm audit --prod --audit-level high` in CI; `tests/unit/route-auth.test.ts` fails if an API route skips `handler()` or auth without being on the public allowlist.
- Data: owners export everything as a ZIP and delete the workspace at `/w/:slug/settings/data`. Deleted workspaces are hidden at once (app and RLS), restorable by staff from `/admin/workspaces/:id`, and hard-deleted with their files by the daily `workspace.purge` job 30 days later.
- Backups: `scripts/restore-test.sh` (dump, restore into a scratch DB, compare counts, migrations, RLS and policies).
- Legal pages `/terms`, `/privacy`, `/ai-disclosure` are marked DRAFT FOR LEGAL REVIEW and set to noindex.
- Load tests: `loadtest/` (k6; 50 editors, 20 dub jobs). Not yet run against staging.
