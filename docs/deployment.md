# Deployment

Two environments, each fully separate:

| | Staging | Production |
|---|---|---|
| Supabase project | `kissa-staging` (Mumbai) | `kissa-prod` (Mumbai, **PITR on**) |
| R2 bucket | `kissa-staging` | `kissa-prod` |
| Razorpay | test keys | live keys |
| PostHog project | Kissa Staging | Kissa |
| Vercel | Preview deployments + staging branch | Production |
| Fly app | `kissa-worker-staging` | `kissa-worker` |

## Web (Vercel)
- `vercel.json` pins the functions region to `bom1` (Mumbai).
- Set env vars per Vercel environment (Production / Preview). Preview uses the staging values.
- Security headers come from `next.config.ts` (`lib/security-headers.ts`): CSP, HSTS, frame-ancestors none
  (review pages `/r/*` allow same-origin framing only).

## Workers (Fly.io)
- Image: `docker/worker.Dockerfile` (ffmpeg + libass, Noto Indic fonts, Chromium).
- `fly.toml` defines two process groups from the same image:
  - `jobs`: LLM, TTS, exports and all crons. `WORKER_GROUP=jobs`, concurrency 4.
  - `media`: ffmpeg, dubbing, lip-sync, packaging. `WORKER_GROUP=media`, concurrency 2, bigger VM.
- Health check: `GET :8080/healthz` (200 once queues are registered and the DB answers; 503 while stopping).
- Graceful shutdown: SIGTERM → pg-boss `stop({graceful, timeout: 20s})`; Fly `kill_timeout` is 30 s.
- Scale: `fly scale count jobs=2 media=2 --app kissa-worker`. Fly has no queue-depth autoscaler; see the runbook.
- Secrets: `fly secrets set KEY=value --app kissa-worker`. Never in `fly.toml` or the repo.

First-time setup:
```bash
fly apps create kissa-worker-staging && fly apps create kissa-worker
fly secrets import --app kissa-worker < prod.env      # from your password manager, then delete the file
fly deploy --app kissa-worker --remote-only
fly scale count jobs=1 media=1 --app kissa-worker
```

## CI/CD (`.github/workflows/deploy.yml`)
1. CI (`ci.yml`) runs on every push: `pnpm audit --prod --audit-level high`, lint, typecheck, tests.
2. When CI passes on `main`, **staging** deploys: `pnpm db:migrate` → `flyctl deploy` → `vercel deploy`.
3. **Production** runs the same steps after a reviewer approves the `production` GitHub environment.
   Migrations run before the new code, so every migration must work with the old code too
   (add columns nullable, backfill, then tighten in a later release).

To switch it on:
1. GitHub → Settings → Environments: create `staging`, `production` (add yourself as Required reviewer), `restore-test`.
2. Add secrets to each environment: `DATABASE_URL` (direct connection, port 5432), `VERCEL_TOKEN`,
   `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, `FLY_API_TOKEN`, `FLY_APP`.
3. Settings → Variables: `DEPLOY_ENABLED=true`.

## Database
- Migrations: `db/migrations` (drizzle). Applied by `pnpm db:migrate` in the deploy workflow.
- Backups: enable PITR on the production Supabase project (Settings → Add-ons). Daily backups alone are not enough.
- Weekly restore test: `.github/workflows/restore-test.yml` runs `scripts/restore-test.sh` every Monday 04:00 IST
  into a scratch Supabase project, and fails if row counts, migrations, RLS or policies don't match.

## Rate limits
- AI requests: 120/hour per user, 600/hour per workspace (env `AI_RATE_LIMIT_*`). Counted on every AI job
  enqueue and every synchronous AI call. Budget caps in `llm_calls` still apply separately.
- Public forms: Hook Checker (per-IP daily + Turnstile), takedown reports (5 per hashed IP per hour, shared via `rate_limits`), demo form (per email).
