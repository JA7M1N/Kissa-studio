import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db as defaultDb, type DB } from "../db";
import { monthStartIst } from "./store";

export const usageQuery = z
  .object({
    from: z.iso.datetime({ offset: true }).or(z.iso.date()).optional(),
    to: z.iso.datetime({ offset: true }).or(z.iso.date()).optional(),
  })
  .transform((q) => {
    const to = q.to ? new Date(q.to.length === 10 ? `${q.to}T23:59:59.999+05:30` : q.to) : new Date();
    const from = q.from ? new Date(q.from.length === 10 ? `${q.from}T00:00:00+05:30` : q.from) : monthStartIst(to);
    return { from, to };
  });

type Row = { key: string; calls: number; cost_paise: number; input_tokens: number; output_tokens: number };

/** Cost by feature, by model and by day (IST) for one workspace. */
export async function llmUsage(workspaceId: string, from: Date, to: Date, database: DB = defaultDb()) {
  const group = async (keyExpr: ReturnType<typeof sql>) => {
    const rows = await database.execute<Row>(sql`
      select ${keyExpr} as key, count(*)::int as calls,
             coalesce(sum(cost_paise),0)::int as cost_paise,
             coalesce(sum(input_tokens),0)::int as input_tokens,
             coalesce(sum(output_tokens),0)::int as output_tokens
      from llm_calls
      where workspace_id = ${workspaceId} and created_at >= ${from.toISOString()} and created_at <= ${to.toISOString()}
      group by 1 order by 1`);
    return Array.from(rows);
  };
  const [byFeature, byModel, byDay, byStatus] = await Promise.all([
    group(sql`feature`),
    group(sql`provider || '/' || model`),
    group(sql`to_char(created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD')`),
    group(sql`status::text`),
  ]);
  const total_paise = byFeature.reduce((a, r) => a + r.cost_paise, 0);
  return { from: from.toISOString(), to: to.toISOString(), total_paise, byFeature, byModel, byDay, byStatus };
}
