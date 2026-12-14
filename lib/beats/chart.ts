/** Data for the retention curve chart (client-safe, pure). */
import { DROPOFF_ZONE } from "./rules";

export interface ChartPoint {
  episode: number;
  tension: number | null;
  hook: number | null;
  cliffhanger: number | null;
  zone: "free" | "dropoff" | "paywall" | "paid";
}

export function retentionData(
  eps: { number: number; beat: { tension: number } | null; score: { hook_score: number; cliffhanger_score: number } | null }[],
  paywall: number,
): ChartPoint[] {
  return [...eps]
    .sort((a, b) => a.number - b.number)
    .map((e) => ({
      episode: e.number,
      tension: e.beat?.tension ?? null,
      hook: e.score?.hook_score ?? null,
      cliffhanger: e.score?.cliffhanger_score ?? null,
      zone:
        e.number === paywall
          ? "paywall"
          : (DROPOFF_ZONE as readonly number[]).includes(e.number)
            ? "dropoff"
            : e.number < paywall
              ? "free"
              : "paid",
    }));
}

/** Field-level diff for the Fix dialog. */
export function beatDiff(a: Record<string, unknown>, b: Record<string, unknown>): { field: string; before: string; after: string }[] {
  const flat = (o: Record<string, unknown>, prefix = ""): Record<string, string> =>
    Object.entries(o).reduce<Record<string, string>>((acc, [k, v]) => {
      const key = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === "object" && !Array.isArray(v)) Object.assign(acc, flat(v as Record<string, unknown>, key));
      else acc[key] = Array.isArray(v) ? v.join(", ") : String(v ?? "");
      return acc;
    }, {});
  const fa = flat(a);
  const fb = flat(b);
  return [...new Set([...Object.keys(fa), ...Object.keys(fb)])]
    .filter((k) => fa[k] !== fb[k])
    .map((k) => ({ field: k, before: fa[k] ?? "", after: fb[k] ?? "" }));
}
