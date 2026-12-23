/**
 * Kissa Studio job worker. Run with `pnpm worker` (dev, watch) or `pnpm worker:start`.
 * Uses the react-server export condition so lib/server modules (which import "server-only")
 * load outside Next.js.
 */
import { PgBoss } from "pg-boss";
import { env } from "@/lib/server/env";
import { sql } from "@/lib/server/db";
import { JOB_NAMES } from "@/lib/server/jobs";
import { logger } from "@/lib/log";
import * as Sentry from "@sentry/node";
import { withCostContext } from "@/lib/server/cost-context";
import { handlers, workOptions, type JobContext } from "./registry";
import { seriesIdForJob } from "./lib/job-context";

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV,
    tracesSampleRate: 0,
    initialScope: { tags: { service: process.env.KISSA_SERVICE ?? "worker" } },
  });
}

async function main() {
  const e = env(); // fail fast on bad env
  const boss = new PgBoss(e.DATABASE_URL);
  boss.on("error", (err) => logger.error({ err }, "pg-boss error"));
  await boss.start();

  for (const name of JOB_NAMES) {
    await boss.createQueue(name);
    const handler = handlers[name];
    await boss.work(name, { batchSize: 1, ...workOptions[name] }, async (jobs) => {
      const job = jobs[0];
      const ctx: JobContext = {
        progress: async (pct) => {
          const p = Math.max(0, Math.min(100, Math.round(pct)));
          await sql()`insert into job_progress (job_id, progress) values (${job.id}, ${p})
            on conflict (job_id) do update set progress = excluded.progress, updated_at = now()`;
        },
      };
      const started = Date.now();
      const seriesId = await seriesIdForJob(job.data).catch(() => null);
      try {
        // LLM and TTS cost rows written during the job carry its series_id.
        const result = await withCostContext({ seriesId }, () => handler(job as never, ctx));
        logger.info({ job: name, jobId: job.id, ms: Date.now() - started }, "job completed");
        return result;
      } catch (err) {
        logger.error({ err, job: name, jobId: job.id }, "job failed");
        Sentry.withScope((scope) => {
          scope.setTag("job", name);
          scope.setContext("job", { id: job.id, seriesId });
          Sentry.captureException(err);
        });
        throw err;
      }
    });
    logger.info({ queue: name }, "worker registered");
  }
  // Takedown SLA escalation (Prompt 16): every 15 minutes, UTC.
  await boss.schedule("takedown.escalate", "*/15 * * * *", {}, { tz: "UTC" });
  // Included minutes expire at period end (Prompt 17): hourly sweep.
  await boss.schedule("credits.expire", "5 * * * *", {}, { tz: "UTC" });
  await boss.schedule("public.purge", "20 * * * *", {}, { tz: "UTC" });
  // Founder digest (Prompt 19): daily at 09:00 IST.
  await boss.schedule("admin.digest", "30 3 * * *", {}, { tz: "UTC" });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "worker shutting down");
    await boss.stop({ graceful: true, timeout: 20_000 });
    await Sentry.flush(2000).catch(() => undefined);
    await sql().end({ timeout: 5 });
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  logger.info("worker started");
}

main().catch((err) => {
  // EnvError messages are already readable; print them plainly.
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
