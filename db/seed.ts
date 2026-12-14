/**
 * Idempotent seed: demo workspace, owner user (SEED_EMAIL), two platform profiles.
 * Safe to run any number of times. Usage: pnpm db:seed
 */
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

export const DEMO_SLUG = "demo";

export const DEMO_PROFILES = [
  {
    name: "Standard 90s × 60, paywall 11",
    episode_seconds_min: 60,
    episode_seconds_max: 120,
    episode_count: 60,
    free_episodes: 10,
    paywall_episode: 11,
    content_rules: { brand_safe: true },
    delivery_spec: {
      aspect: "9:16",
      subtitle_style: { font: "Noto Sans", position: "bottom", max_lines: 2 },
      file_formats: ["mp4", "srt"],
      label_position: "top-left",
    },
  },
  {
    name: "Short 45s × 80, paywall 10",
    episode_seconds_min: 30,
    episode_seconds_max: 60,
    episode_count: 80,
    free_episodes: 9,
    paywall_episode: 10,
    content_rules: { brand_safe: true },
    delivery_spec: {
      aspect: "9:16",
      subtitle_style: { font: "Noto Sans", position: "bottom", max_lines: 2 },
      file_formats: ["mp4", "srt"],
      label_position: "top-left",
    },
  },
] as const;

async function ensureAuthUser(client: postgres.Sql, email: string): Promise<string> {
  const found = await client<{ id: string }[]>`select id from auth.users where lower(email) = lower(${email}) limit 1`;
  if (found[0]) return found[0].id;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  // Real Supabase: create through the Admin API so GoTrue owns the row.
  const isStub = (
    await client`select 1 from information_schema.columns
                 where table_schema='auth' and table_name='users' and column_name='instance_id'`
  ).length === 0;
  if (!isStub && url && key) {
    const { createClient } = await import("@supabase/supabase-js");
    const admin = createClient(url, key, { auth: { persistSession: false } });
    const { data, error } = await admin.auth.admin.createUser({ email, email_confirm: true });
    if (error) throw error;
    return data.user.id;
  }
  // Local Postgres / CI stand-in auth schema.
  const [row] = await client<{ id: string }[]>`insert into auth.users (email) values (${email}) returning id`;
  return row.id;
}

export async function seed(url: string, email: string) {
  const client = postgres(url, { max: 1, onnotice: () => {} });
  const db = drizzle(client, { schema });
  try {
    const ownerId = await ensureAuthUser(client, email);

    const [ws] = await db
      .insert(schema.workspaces)
      .values({
        name: "Demo Studio",
        slug: DEMO_SLUG,
        settings: { default_language: "hi", monthly_llm_budget_paise: 200_000, flags: {} },
      })
      .onConflictDoUpdate({ target: schema.workspaces.slug, set: { name: sql`excluded.name` } })
      .returning();

    await db
      .insert(schema.members)
      .values({ workspace_id: ws.id, user_id: ownerId, role: "owner" })
      .onConflictDoNothing({ target: [schema.members.workspace_id, schema.members.user_id] });

    for (const p of DEMO_PROFILES) {
      await db
        .insert(schema.platformProfiles)
        .values({ ...p, workspace_id: ws.id })
        .onConflictDoNothing({
          target: [schema.platformProfiles.workspace_id, schema.platformProfiles.name],
        });
    }

    // Global voice library (workspace_id null) is populated in Prompt 13. Nothing to insert yet.
    const profiles = await db
      .select({ id: schema.platformProfiles.id })
      .from(schema.platformProfiles)
      .where(eq(schema.platformProfiles.workspace_id, ws.id));
    const owners = await db
      .select({ id: schema.members.id })
      .from(schema.members)
      .where(and(eq(schema.members.workspace_id, ws.id), eq(schema.members.role, "owner")));

    return { workspaceId: ws.id, ownerId, profiles: profiles.length, owners: owners.length };
  } finally {
    await client.end();
  }
}

const isMain = process.argv[1]?.endsWith("seed.ts");
if (isMain) {
  const url = process.env.DATABASE_URL;
  const email = process.env.SEED_EMAIL;
  if (!url || !email) {
    console.error("DATABASE_URL and SEED_EMAIL are required");
    process.exit(1);
  }
  seed(url, email)
    .then((r) => console.log("Seeded", r))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
