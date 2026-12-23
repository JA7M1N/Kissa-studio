# Runbook

On-call basics for Kissa Studio. Times are IST unless marked UTC.

## Deploy
Normal path: merge to `main` → CI → staging deploys automatically → approve **production** in
GitHub → Actions → Deploy. Migrations run first, then workers, then web.

Manual (CI down):
```bash
DATABASE_URL=<prod direct url> pnpm db:migrate
fly deploy --app kissa-worker --remote-only --strategy rolling
npx vercel deploy --prod
```

## Rollback
- **Web:** Vercel → Deployments → previous deployment → *Promote to Production* (instant).
- **Workers:** `fly releases --app kissa-worker`, then `fly deploy --app kissa-worker --image <previous image ref>`.
- **Database:** migrations are forward-only. Write a new migration that undoes the change and deploy it.
  Only restore from backup for data loss (below), never to undo a schema change.

## Rotate keys
Rotate at once if a key may have leaked; otherwise every 6 months.
1. Create the new key in the vendor dashboard (keep the old one live).
2. Update it in **all** places it lives: Vercel (Production + Preview as needed), `fly secrets set` for
   `kissa-worker` and `kissa-worker-staging`, GitHub environment secrets if CI uses it.
3. Redeploy (Fly restarts machines on `secrets set`; Vercel needs a redeploy).
4. Check `/api/health` and one job of each kind (`/admin/jobs`), then revoke the old key.
5. Record the rotation in the incident log.

| Secret | Where | Notes |
|---|---|---|
| SUPABASE_SERVICE_ROLE_KEY, DATABASE_URL | Vercel, Fly, GitHub | Rotate DB password in Supabase → Database settings. |
| ANTHROPIC/OPENAI/GOOGLE/SARVAM_API_KEY | Vercel, Fly | Per-environment keys; never share staging and prod keys. |
| ELEVENLABS_API_KEY, NAVANA_API_KEY, SYNC_API_KEY | Fly | |
| RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET | Vercel, Fly | Update the webhook secret in the Razorpay dashboard at the same time. |
| SYNC_WEBHOOK_SECRET | Vercel | Update in the Sync dashboard at the same time. |
| R2 keys | Vercel, Fly | Create a new R2 API token scoped to the one bucket. |
| RESEND_API_KEY, TURNSTILE_SECRET_KEY, SENTRY/POSTHOG | Vercel, Fly | |

## Vendor outage (LLM or TTS)
1. Confirm: `/admin/kpis` error rate, Sentry, the vendor's status page.
2. The router already falls back to the next provider for each feature. If the fallback is also bad
   or too slow, override routing:
   - One workspace: `/admin/workspaces/<id>` → Routing, set e.g. `script.draft` → `[{"provider":"openai","model":"…"}]`.
   - All workspaces: edit `lib/server/llm/routing.ts` defaults and deploy (or set per workspace for the biggest customers first).
3. TTS: switch the voice casting to another provider's voice for affected series; dubs re-run per episode.
4. Retry failed jobs from `/admin/jobs` once the vendor recovers.
5. Remove overrides afterwards (set routing to `{}`).

## Takedown on-call (2-hour SLA)
Reports arrive at `/report`; on-call is alerted by email/webhook at once and re-alerted by the
`takedown.escalate` cron every 15 minutes until resolved.
1. Open `/admin/takedowns`; the SLA clock started when the report arrived.
2. Find the asset(s); if the complaint is plausible, **Disable** them (the asset stops being served),
   otherwise reject with a reason. Target: resolved within 2 hours of receipt.
3. Reply to the complainant with the outcome and record notes.
4. If a cloned voice is involved, check the consent record; revoke the voice if consent is disputed.
5. Escalate to the founder for legal threats or law-enforcement requests.

## Restore from backup
- **Accidental deletion of a few rows:** restore PITR into a *new* Supabase project at a time just before
  the incident, copy the rows across with `pg_dump --data-only --table=…`, then delete the temp project.
- **Whole database lost:** Supabase → Database → Backups → PITR restore to the chosen time (this replaces
  the project's data). Put the app in maintenance (Vercel: promote a maintenance deployment), scale workers
  to zero (`fly scale count jobs=0 media=0`), restore, run `pnpm db:migrate`, scale back up.
- **Deleted workspace:** within 30 days, `/admin/workspaces/<id>` → Restore workspace. After the purge, only PITR.
- Verify any restore with `scripts/restore-test.sh` against the restored database.

## Queue backed up
- `/admin/jobs` shows depth per queue. For media backlog: `fly scale count media=3 --app kissa-worker`;
  for jobs backlog: `fly scale count jobs=3`. Scale back once drained.
- Many failures with the same error usually mean a vendor or key problem; fix that before retrying.

## Incident template
```
Title:
Severity: SEV1 (down / data at risk) | SEV2 (feature broken) | SEV3 (degraded)
Start (IST):            Detected (IST):           Resolved (IST):
Impact: who and what was affected, how many workspaces
Timeline:
- HH:MM  what happened / what we did
Root cause:
What went well / what didn't:
Follow-ups (owner, due date):
Customer communication sent? (Y/N, link)
Personal data breach? If yes: notify affected users and the Data Protection Board as required.
```
