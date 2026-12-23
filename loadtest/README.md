# Load tests (k6)

Run against **staging** only. Install k6: https://grafana.com/docs/k6/latest/set-up/install-k6/

Setup (once):
1. Seed a staging workspace with a series of 20+ episodes with approved scripts and one
   localization with voices cast (`pnpm db:seed` against staging, or the sample series).
2. Sign in as 50 test users (or one user if you only want throughput numbers) and copy each
   session cookie (`sb-…-auth-token…`) into `loadtest/cookies.json` as `["cookie1", "cookie2", …]`.
   This file is gitignored; delete it after the run.

```bash
# 50 concurrent editors: open episode, take lock, save versions, read comments. ~10 min.
k6 run -e BASE_URL=https://staging.example.com -e SLUG=loadtest -e SERIES_ID=<uuid> loadtest/editors.js

# 20 concurrent dub jobs and queue drain time. Uses real TTS credits on staging.
k6 run -e BASE_URL=https://staging.example.com -e SLUG=loadtest -e SERIES_ID=<uuid> -e LOCALIZATION_ID=<uuid> loadtest/dubs.js
```

Pass/fail thresholds are in each script: p95 < 500 ms for non-AI routes, < 1% errors.
Record the summary (p95 per route, drain time) in `docs/launch-checklist.md`.

Watch while it runs: `/admin/jobs` (queue depth), Supabase → Reports (CPU, connections), Fly metrics.
