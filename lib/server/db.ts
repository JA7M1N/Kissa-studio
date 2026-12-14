import "server-only";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "@/db/schema";
import { env } from "./env";

type DB = PostgresJsDatabase<typeof schema>;

const g = globalThis as unknown as { __kissaSql?: postgres.Sql; __kissaDb?: DB };

/** Raw postgres-js client (shared, pooled). */
export function sql(): postgres.Sql {
  if (!g.__kissaSql) {
    g.__kissaSql = postgres(env().DATABASE_URL, {
      max: Number(process.env.DB_POOL_MAX ?? 10),
      prepare: false, // required for Supabase transaction pooler (pgbouncer)
    });
  }
  return g.__kissaSql;
}

/** Drizzle client. All server DB access goes through this. */
export function db(): DB {
  if (!g.__kissaDb) g.__kissaDb = drizzle(sql(), { schema });
  return g.__kissaDb;
}

export type { DB };

export async function pingDb(): Promise<boolean> {
  try {
    await sql()`select 1`;
    return true;
  } catch {
    return false;
  }
}
