import { sql } from "@/lib/server/db";

/** The series a job works on, from its payload (directly, or via its localization or episode). */
export async function seriesIdForJob(data: unknown): Promise<string | null> {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  const uuid = (v: unknown) => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null);
  const direct = uuid(d.seriesId);
  if (direct) return direct;
  const loc = uuid(d.localizationId);
  if (loc) {
    const [r] = await sql()<{ series_id: string }[]>`select series_id from localizations where id = ${loc}`;
    if (r) return r.series_id;
  }
  const ep = uuid(d.episodeId);
  if (ep) {
    const [r] = await sql()<{ series_id: string }[]>`select series_id from episodes where id = ${ep}`;
    if (r) return r.series_id;
  }
  return null;
}
