import "server-only";
import { PgBoss, type SendOptions } from "pg-boss";
import { env } from "./env";
import { sql } from "./db";
import { logger } from "./logger";
import { AppError } from "./errors";
import { assertAiRateLimit } from "./rate-limit";

/** All job names in one place so producers and the worker agree. */
export const JOB_NAMES = ["health.ping", "bible.generate", "style.ingest", "style.revoke", "beats.generate", "beats.score", "script.draft", "script.batch", "eval.episode", "eval.series", "export.run", "loc.translate", "loc.srt", "voice.profiles", "voice.sample", "media.probe", "dub.episode", "lipsync.segments", "lipsync.poll", "lipsync.splice", "loc.package", "takedown.escalate", "billing.invoice", "credits.expire", "public.purge", "admin.digest", "workspace.export", "workspace.purge"] as const;
export type JobName = (typeof JOB_NAMES)[number];

export type JobState = "created" | "retry" | "active" | "completed" | "cancelled" | "failed";
export interface JobStatus {
  id: string;
  name: string;
  state: JobState;
  progress: number | null;
  output: unknown;
  error: unknown;
  /** workspaceId from the job payload, used to authorise GET /api/jobs/:id. */
  workspaceId: string | null;
}

const g = globalThis as unknown as { __kissaBoss?: Promise<PgBoss> };

/** Producer-side pg-boss instance (no workers; supervise/schedule off in the web process). */
export function boss(): Promise<PgBoss> {
  if (!g.__kissaBoss) {
    g.__kissaBoss = (async () => {
      const b = new PgBoss({ connectionString: env().DATABASE_URL, supervise: false, schedule: false });
      b.on("error", (err) => logger.error({ err }, "pg-boss error"));
      await b.start();
      for (const name of JOB_NAMES) await b.createQueue(name);
      return b;
    })().catch((err) => {
      g.__kissaBoss = undefined;
      throw err;
    });
  }
  return g.__kissaBoss;
}

/** Jobs that call an LLM or TTS vendor on a user's behalf: rate-limited per user and workspace. */
export const AI_JOBS: readonly JobName[] = ["bible.generate", "beats.generate", "beats.score", "script.draft", "script.batch", "eval.episode", "eval.series", "export.run", "loc.translate", "voice.profiles", "voice.sample", "dub.episode", "lipsync.segments", "style.ingest"];

export async function enqueue<T extends object>(
  name: JobName,
  payload: T,
  opts: SendOptions & { dedupeKey?: string } = {},
): Promise<string> {
  const { dedupeKey, ...sendOpts } = opts;
  if (AI_JOBS.includes(name)) {
    const p = payload as { userId?: string; workspaceId?: string };
    await assertAiRateLimit({ userId: p.userId, workspaceId: p.workspaceId });
  }
  const b = await boss();
  if (dedupeKey) {
    const running = await sql()<{ id: string }[]>`
      select id from pgboss.job
      where name = ${name} and state in ('created', 'retry', 'active') and data->>'dedupeKey' = ${dedupeKey}
      limit 1`;
    if (running[0]) {
      throw new AppError("CONFLICT", "This is already being generated. Wait for it to finish.", 409, {
        job_id: running[0].id,
      });
    }
  }
  const data = dedupeKey ? { ...payload, dedupeKey } : payload;
  const id = await b.send(name, data, { retryLimit: 2, retryBackoff: true, ...sendOpts });
  if (!id) throw new Error(`Job ${name} was not created (singleton/throttle?)`);
  return id;
}

/**
 * Look up a job by id alone (the API only knows the id). Progress is written by
 * job handlers via reportProgress() into public.job_progress.
 */
export async function getJob(id: string): Promise<JobStatus | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  await boss(); // ensures pgboss schema exists
  const rows = await sql()<{ id: string; name: string; state: JobState; output: unknown; workspace_id: string | null }[]>`
    select id, name, state::text as state, output, data->>'workspaceId' as workspace_id
    from pgboss.job where id = ${id} limit 1`;
  const row = rows[0];
  if (!row) return null;
  const prog = await sql()<{ progress: number }[]>`
    select progress from job_progress where job_id = ${id} limit 1`.catch(() => []);
  const failed = row.state === "failed";
  return {
    id: row.id,
    name: row.name,
    state: row.state,
    progress: row.state === "completed" ? 100 : (prog[0]?.progress ?? null),
    output: failed ? null : row.output,
    error: failed ? row.output : null,
    workspaceId: row.workspace_id,
  };
}

export async function pingQueue(): Promise<boolean> {
  try {
    const b = await boss();
    await b.getQueue("health.ping");
    return true;
  } catch {
    return false;
  }
}
