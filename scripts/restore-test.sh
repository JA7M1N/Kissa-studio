#!/usr/bin/env bash
# Weekly backup restore test (Prompt 20).
#
# Dumps the source database, restores it into a scratch database, and checks that the
# restore is usable: same migrations, same row counts, RLS on every public table.
# Exit 0 = restore verified. Prints a summary for docs/launch-checklist.md.
#
# Usage:
#   SOURCE_DATABASE_URL=postgres://...  SCRATCH_DATABASE_URL=postgres://...  scripts/restore-test.sh
# Use a direct connection (port 5432), not the pooler. The scratch database is WIPED.
# For a plain Postgres scratch (no Supabase), set RESTORE_STUB_AUTH=1 to create the
# auth.uid() function and the anon/authenticated/service_role roles the policies use.
set -euo pipefail

: "${SOURCE_DATABASE_URL:?set SOURCE_DATABASE_URL}"
: "${SCRATCH_DATABASE_URL:?set SCRATCH_DATABASE_URL}"
if [[ "$SOURCE_DATABASE_URL" == "$SCRATCH_DATABASE_URL" ]]; then
  echo "SOURCE and SCRATCH must differ: the scratch database is wiped" >&2
  exit 2
fi

SCHEMAS=(public drizzle pgboss)
TABLES=(auth.users workspaces members series episodes script_versions localizations translated_lines consent_records media_assets audit_log llm_calls)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
start=$(date +%s)

schema_args=()
for s in "${SCHEMAS[@]}"; do schema_args+=(--schema="$s"); done

echo "== Dumping source"
pg_dump "$SOURCE_DATABASE_URL" -Fc --no-owner --no-privileges "${schema_args[@]}" -f "$work/backup.dump"
echo "   $(du -h "$work/backup.dump" | cut -f1)"

echo "== Preparing scratch"
psql "$SCRATCH_DATABASE_URL" -v ON_ERROR_STOP=1 -q <<'SQL'
DROP SCHEMA IF EXISTS public CASCADE;
DROP SCHEMA IF EXISTS drizzle CASCADE;
DROP SCHEMA IF EXISTS pgboss CASCADE;
CREATE SCHEMA public;
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
SQL
if [[ "${RESTORE_STUB_AUTH:-0}" == "1" ]]; then
  psql "$SCRATCH_DATABASE_URL" -v ON_ERROR_STOP=1 -q <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;
DROP SCHEMA IF EXISTS auth CASCADE;
CREATE SCHEMA auth;
-- Same stand-in as db/migrations/0000_extensions.sql.
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT nullif(coalesce(current_setting('request.jwt.claim.sub', true),
                         (current_setting('request.jwt.claims', true)::jsonb ->> 'sub')), '')::uuid
$f$;
CREATE TABLE IF NOT EXISTS auth.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE, phone text,
  created_at timestamptz NOT NULL DEFAULT now());
SQL
fi

echo "== Restoring"
# auth.users first: members and other tables reference it. Only the columns our FKs and
# views need (Supabase keeps the rest; a real disaster recovery uses PITR, not this script).
psql "$SOURCE_DATABASE_URL" -v ON_ERROR_STOP=1 -q -c "\\copy (select id, email, phone, created_at from auth.users) to '$work/users.csv' csv"
psql "$SCRATCH_DATABASE_URL" -v ON_ERROR_STOP=1 -q -c "delete from auth.users" -c "\\copy auth.users (id, email, phone, created_at) from '$work/users.csv' csv"
# public already exists (extensions live there); ignore only that one "already exists" error.
pg_restore -d "$SCRATCH_DATABASE_URL" --no-owner --no-privileges --exit-on-error -l "$work/backup.dump" \
  | grep -v ' SCHEMA - public ' > "$work/list"
pg_restore -d "$SCRATCH_DATABASE_URL" --no-owner --no-privileges --exit-on-error -L "$work/list" "$work/backup.dump"

echo "== Checking"
fail=0
q() { psql "$1" -tAq -v ON_ERROR_STOP=1 -c "$2"; }

src_m=$(q "$SOURCE_DATABASE_URL" "select count(*) from drizzle.__drizzle_migrations")
dst_m=$(q "$SCRATCH_DATABASE_URL" "select count(*) from drizzle.__drizzle_migrations")
printf '   %-22s source %-8s restored %s\n' "migrations" "$src_m" "$dst_m"
[[ "$src_m" == "$dst_m" ]] || fail=1

for t in "${TABLES[@]}"; do
  a=$(q "$SOURCE_DATABASE_URL" "select count(*) from $t")
  b=$(q "$SCRATCH_DATABASE_URL" "select count(*) from $t")
  printf '   %-22s source %-8s restored %s\n' "$t" "$a" "$b"
  [[ "$a" == "$b" ]] || fail=1
done

no_rls=$(q "$SCRATCH_DATABASE_URL" "select string_agg(relname, ', ') from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity")
if [[ -n "$no_rls" ]]; then echo "   RLS missing on: $no_rls"; fail=1; else echo "   RLS enabled on every public table"; fi

policies=$(q "$SCRATCH_DATABASE_URL" "select count(*) from pg_policies where schemaname = 'public'")
echo "   policies restored: $policies"
[[ "$policies" -gt 0 ]] || fail=1

secs=$(( $(date +%s) - start ))
if [[ $fail -eq 0 ]]; then
  echo "RESTORE TEST PASSED in ${secs}s on $(date -u +%Y-%m-%dT%H:%MZ)"
else
  echo "RESTORE TEST FAILED after ${secs}s" >&2
  exit 1
fi
