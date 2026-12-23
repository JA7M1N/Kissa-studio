# Launch checklist

Tick each item with the date and who checked it. Attach evidence (logs, screenshots) under each item.

## Infrastructure
- [ ] Production Supabase project in Mumbai, PITR enabled
- [ ] Staging and production fully separate (DB, R2, Razorpay, PostHog)
- [ ] Production deployed from CI with the migration approval gate (no-op change deployed end to end)
- [ ] Workers healthy in both process groups (`fly status --app kissa-worker`, `/healthz` 200)
- [ ] Backups verified: `scripts/restore-test.sh` passed against the production backup (attach log)
- [ ] Weekly restore-test workflow green at least once

## Security
- [ ] Route-auth enumeration test passing (`tests/unit/route-auth.test.ts`)
- [ ] Security headers present on production (`curl -I https://<domain>`), no CSP errors in the browser console
- [ ] `pnpm audit --prod --audit-level high` clean in CI
- [ ] All secrets only in Vercel / Fly / GitHub environments; `.env` files deleted from laptops after import
- [ ] R2 buckets private, no public listing; signed URLs expire within 1 hour
- [ ] AI vendor retention / no-training settings confirmed (docs/subprocessors.md)

## Monitoring
- [ ] Alerts tested: Sentry alert fires on a test error; takedown alert reaches on-call; founder digest arrives
- [ ] Status page set up (e.g. Better Stack / Instatus) and linked from the footer
- [ ] PostHog events arriving from production

## Compliance and legal
- [ ] Takedown drill done end to end in **under 2 hours** (report → alert → disable → reply). Record times.
- [ ] Legal pages reviewed by counsel; "DRAFT FOR LEGAL REVIEW" banner removed: /terms, /privacy, /ai-disclosure, /report
- [ ] Grievance Officer name and email set (GRIEVANCE_OFFICER_* env)
- [ ] AI label wording and metadata reviewed by counsel

## Payments
- [ ] Razorpay live mode tested with a ₹1 payment **and refund**
- [ ] Webhook secret set in the Razorpay dashboard; invoice PDF generated with correct GSTIN

## Product
- [ ] All exports verified in Hindi + one South Indian language (PDF, DOCX/Excel, SRT, delivery package)
- [ ] Sample series loads for a new workspace; onboarding checklist completes
- [ ] Workspace export ZIP downloads and opens; delete → restore works within 30 days

## Load test (staging)
- [ ] `loadtest/editors.js`: 50 concurrent editors. p95 for non-AI routes < 500 ms. Result: ______
- [ ] `loadtest/dubs.js`: 20 concurrent dub jobs. Queue drain time: ______
- [ ] Hotspots found and fixed (list):

## Evidence

### Restore test (local, 2026-12-23)
Run of `scripts/restore-test.sh` between two local Postgres 16 databases (migrated schema, sample rows),
with `RESTORE_STUB_AUTH=1`. **Not** the production backup; repeat against production before launch.
```
== Checking
   migrations             source 16       restored 16
   auth.users             source 1        restored 1
   workspaces             source 1        restored 1
   members                source 1        restored 1
   series                 source 0        restored 0
   episodes               source 0        restored 0
   script_versions        source 0        restored 0
   localizations          source 0        restored 0
   translated_lines       source 0        restored 0
   consent_records        source 0        restored 0
   media_assets           source 0        restored 0
   audit_log              source 0        restored 0
   llm_calls              source 0        restored 0
   RLS enabled on every public table
   policies restored: 33
RESTORE TEST PASSED in 2s on 2026-12-23T00:18Z
```
