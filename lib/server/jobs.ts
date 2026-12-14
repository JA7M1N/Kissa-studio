import "server-only";
import { PgBoss, type SendOptions } from "pg-boss";
import { env } from "./env";
import { sql } from "./db";
import { logger } from "./logger";

/** All job names in one place so producers and the worker agree. */
export const JOB_NAMES = ["health.ping"] as const;
export type JobName = (typeof JOB_NAMES)[number];

export type JobState = "created" | "retry" | "active" | "completed" | "cancelled" | "failed";
export interface JobStatus {
  id: string;
  name: string;
  state: JobState;
  progress: number | null;
  output: unknown;
  error: unknown;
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

export async function enqueue<T extends object>(
  name: JobName,
  payload: T,
  opts: SendOptions = {},
): Promise<string> {
  const b = await boss();
  const id = await b.send(name, payload, { retryLimit: 2, retryBackoff: true, ...opts });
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
  const rows = await sql()<{ id: string; name: string; state: JobState; output: unknown }[]>`
    select id, name, state::text as state, output from pgboss.job where id = ${id} limit 1`;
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
