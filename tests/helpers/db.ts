import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/db/schema";
import { runMigrations } from "@/db/migrate";

export const TEST_DB_URL = process.env.TEST_DATABASE_URL || "";
/** Integration tests that need Postgres are skipped when TEST_DATABASE_URL is unset. */
export const hasTestDb = Boolean(TEST_DB_URL);

/** Wipe the test database and apply all migrations from scratch. */
export async function resetTestDb(url = TEST_DB_URL) {
  const c = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await c.unsafe(`
      drop schema if exists public cascade;
      drop schema if exists drizzle cascade;
      drop schema if exists pgboss cascade;
      drop schema if exists auth cascade;
      create schema public;
      grant all on schema public to public;
    `);
  } finally {
    await c.end();
  }
  await runMigrations(url);
}

export function testClient(url = TEST_DB_URL) {
  const client = postgres(url, { max: 4, onnotice: () => {} });
  return { client, db: drizzle(client, { schema }) };
}

export async function createAuthUser(client: postgres.Sql, email: string): Promise<string> {
  const [u] = await client<{ id: string }[]>`insert into auth.users (email) values (${email}) returning id`;
  return u.id;
}
