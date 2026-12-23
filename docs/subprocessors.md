# Subprocessors

Who processes customer data for Kissa Studio, what we send, where, and why.
**DRAFT FOR LEGAL REVIEW.** Re-check each vendor's terms before launch and every 6 months;
vendor data terms change. Last reviewed 2026-12-23.

Rules that apply to every AI vendor:
- API (business) terms only, never consumer apps. Business API terms exclude training on customer data.
- Turn on the strictest retention option the vendor offers (zero data retention where we qualify).
- Send only what the feature needs: the episode or line being worked on, bible excerpts, glossary
  terms. Never send billing data, emails or phone numbers to AI vendors.
- Every call is logged in `llm_calls` / `tts_calls` (vendor, model, tokens, cost); prompt text is not logged there.

| Vendor | Purpose | Data sent | Region | Training / retention |
|---|---|---|---|---|
| Supabase | Database, auth, realtime | All workspace data, account emails/phones | ap-south-1 (Mumbai) | Processor only. PITR backups (enable on production). |
| Cloudflare R2 | File storage (uploads, dubs, exports) | Media files, exports, voice samples | Automatic (set jurisdiction hint; India not a jurisdiction option) | Processor only. Private buckets, signed URLs ≤ 1 h. |
| Vercel | Web hosting | Requests in transit, server logs | bom1 (Mumbai) | Processor only. |
| Fly.io | Job workers | Job payloads in transit, worker logs | bom (Mumbai) | Processor only. |
| Anthropic (Claude API) | Bible, beats, scripts, evaluation, translation | Script and bible text | US (default) | No training without express permission. Prompts/outputs not retained by default except abuse monitoring; some models need 30-day retention. ZDR on request via sales. [docs](https://platform.claude.com/docs/en/build-with-claude/api-and-data-retention) |
| OpenAI API | Fallback LLM, embeddings for style memory | Script text, style samples | US | API data not used for training by default; up to 30-day abuse-monitoring retention; ZDR on request. Verify current terms. |
| Google Gemini API | Fallback LLM | Script text | US/global | **Use a paid (billing-enabled) project only**: unpaid-tier data may be used to improve Google products. |
| Sarvam AI | Indic translation, TTS, LLM | Dialogue lines, translated text | India | Indian vendor. Confirm retention and no-training in the signed DPA before launch. |
| ElevenLabs | TTS and voice cloning | Dialogue lines, consented voice samples | US/EU | Enterprise zero-retention mode where available; voice clones only with a consent record. Verify terms. |
| Navana (optional) | Indic TTS | Dialogue lines | India | Off until NAVANA_TTS_URL is set. Get a DPA first. |
| Sync (sync.so) | Lip-sync (beta) | Video segments + dubbed audio via 1-hour signed URLs | US | Consent record required. Confirm deletion after processing in the DPA. |
| Razorpay | Payments, subscriptions | Workspace name, billing contact, amounts | India | Card/UPI data never reaches us. |
| Resend | Email (invites, takedown alerts, digest) | Recipient email, message body | US | Processor only. |
| PostHog | Product analytics | Pseudonymous user/workspace ids, event names, counts. Never script text. | US or EU cloud (pick EU or self-host if required) | Processor only. |
| Sentry | Error tracking | Stack traces, request metadata (no PII by default) | US or EU | Processor only. |
| Cloudflare Turnstile | Bot check on public forms | Visitor IP, browser signals | Global | Processor only. |
| Axiom / Better Stack (optional) | Log shipping | Structured logs (no prompt text) | US/EU | Off unless configured. |

Data stored outside India: AI and email vendors above. The DPDP Act allows transfers except to
countries the Government restricts; re-check the list before launch.
