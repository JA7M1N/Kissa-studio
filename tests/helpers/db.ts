import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/db/schema";
import { runMigrations } from "@/db/migrate";

export const TEST_DB_URL = process.env.TEST_DATABASE_URL || "";
/** Integration tests that need Postgres are skipped when TEST_DATABASE_URL is unset. */
export const hasTestDb = Boolean(TEST_DB_URL);

/**
 * Give the test database a fresh, fully migrated schema. Migrations run once into a template
 * database (named by a hash of db/migrations); every reset then recreates the test database
 * from that template, which takes milliseconds instead of re-running every migration.
 * Falls back to drop-schema + migrate when the role cannot create databases.
 */
export async function resetTestDb(url = TEST_DB_URL) {
  const target = new URL(url);
  const dbName = decodeURIComponent(target.pathname.slice(1));
  const template = `${dbName}_tpl_${migrationsHash()}`.slice(0, 63);
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const a = postgres(admin.toString(), { max: 1, onnotice: () => {} });
  try {
    const canCreate = await a<{ ok: boolean }[]>`select rolcreatedb or rolsuper as ok from pg_roles where rolname = current_user`;
    if (!canCreate[0]?.ok) return legacyReset(url);
    const exists = await a`select 1 from pg_database where datname = ${template}`;
    if (exists.length === 0) {
      // Drop stale templates from older migration sets, then build this one.
      const stale = await a<{ datname: string }[]>`select datname from pg_database where datname like ${`${dbName}_tpl_%`}`;
      for (const d of stale) await a.unsafe(`drop database if exists "${d.datname}" with (force)`);
      await a.unsafe(`create database "${template}"`);
      const tplUrl = new URL(url);
      tplUrl.pathname = `/${template}`;
      await runMigrations(tplUrl.toString());
    }
    await a.unsafe(`drop database if exists "${dbName}" with (force)`);
    await a.unsafe(`create database "${dbName}" template "${template}"`);
  } finally {
    await a.end();
  }
}

let hashCache: string | undefined;
function migrationsHash(): string {
  if (hashCache) return hashCache;
  const dir = path.join(process.cwd(), "db", "migrations");
  const h = createHash("sha256");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
    h.update(f);
    h.update(readFileSync(path.join(dir, f)));
  }
  hashCache = h.digest("hex").slice(0, 12);
  return hashCache;
}

async function legacyReset(url: string) {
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
