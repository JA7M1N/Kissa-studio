import "server-only";
import { sql } from "drizzle-orm";
import { PLANS, type CreditTier } from "@/lib/billing/plans";
import { db as defaultDb, type DB } from "./db";
import { calibration } from "./eval";

/** Rows from db.execute, across drivers. */
async function rows<T>(database: DB, q: ReturnType<typeof sql>): Promise<T[]> {
  const r = await database.execute(q);
  return (Array.isArray(r) ? r : (r as unknown as { rows: T[] }).rows) as T[];
}

const DUB_TIERS: CreditTier[] = ["dub_ai", "dub_human_qa"];

/** Real minutes from weighted credit-ms for a tier. */
export function minutesFromCreditMs(creditMs: number, tier: CreditTier, config = PLANS) {
  const weight = config.credit_tiers[tier] / config.credit_tiers[config.credit_unit];
  return creditMs / weight / 60_000;
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);

export interface MonthEconomics {
  month: string;
  revenue_paise: number;
  loc_revenue_paise: number;
  llm_paise: number;
  tts_paise: number;
  media_paise: number;
  loc_cost_paise: number;
  dubbed_minutes: number;
  credit_minutes: number;
  vendor_cost_per_min_paise: number | null;
  loc_revenue_per_min_paise: number | null;
  margin_per_min_paise: number | null;
  loc_gross_margin_pct: number | null;
  gross_margin_pct: number | null;
}

/** Everything on /admin/kpis. Reads the kpi_* views (migration 0014). */
export async function kpiReport(database: DB = defaultDb(), opts: { months?: number; now?: Date } = {}) {
  const months = opts.months ?? 6;
  const now = opts.now ?? new Date();
  const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (months - 1), 1)).toISOString().slice(0, 10);

  // Activation
  const act = await rows<{ minutes: number | null }>(
    database,
    sql`select extract(epoch from (first_scored_map_at - signed_up_at)) / 60 as minutes from kpi_activation`,
  );
  const activatedMinutes = act.map((r) => r.minutes).filter((m): m is number => m != null).map(Number);
  const activation = { workspaces: act.length, activated: activatedMinutes.length, median_minutes: median(activatedMinutes) };

  // Quality
  const [q] = await rows<{ ai_approved: number; ai_first_round: number; approved: number }>(
    database,
    sql`select count(*) filter (where ai_drafted)::int as ai_approved,
               count(*) filter (where ai_drafted and revision_count = 0)::int as ai_first_round,
               count(*)::int as approved
        from kpi_episode_quality`,
  );
  const [t] = await rows<{ approved: number; unedited: number }>(
    database,
    sql`select coalesce(sum(approved), 0)::int as approved, coalesce(sum(approved_unedited), 0)::int as unedited from kpi_translation_quality`,
  );
  const calWorkspaces = await rows<{ workspace_id: string }>(database, sql`select distinct workspace_id from evaluations where model = 'human'`);
  let agree = 0;
  let total = 0;
  let calEpisodes = 0;
  for (const w of calWorkspaces) {
    const { report } = await calibration(w.workspace_id, database);
    calEpisodes += report.episodes;
    for (const d of Object.values(report.per_dimension)) {
      agree += d.agree;
      total += d.total;
    }
  }
  const quality = {
    ai_approved: q.ai_approved,
    ai_approved_first_round: q.ai_first_round,
    ai_first_round_pct: pct(q.ai_first_round, q.ai_approved),
    lines_approved: t.approved,
    lines_unedited: t.unedited,
    lines_unedited_pct: pct(t.unedited, t.approved),
    evaluator_agreement_pct: pct(agree, total),
    calibrated_episodes: calEpisodes,
  };

  // Usage (per workspace per month)
  const usageRows = await rows<{ workspace_id: string; name: string; month: string; tier: CreditTier; credit_ms: number }>(
    database,
    sql`select u.workspace_id, w.name, u.month::text as month, u.tier, u.credit_ms::bigint as credit_ms
        from kpi_usage_monthly u join workspaces w on w.id = u.workspace_id
        where u.month >= ${since}::date order by u.month desc`,
  );
  const usageMap = new Map<string, { workspace_id: string; name: string; month: string; dubbed_minutes: number; credit_minutes: number }>();
  for (const r of usageRows) {
    const k = `${r.workspace_id}:${r.month}`;
    const e = usageMap.get(k) ?? { workspace_id: r.workspace_id, name: r.name, month: r.month, dubbed_minutes: 0, credit_minutes: 0 };
    const ms = Number(r.credit_ms);
    e.credit_minutes += ms / 60_000;
    if (DUB_TIERS.includes(r.tier)) e.dubbed_minutes += minutesFromCreditMs(ms, r.tier);
    usageMap.set(k, e);
  }
  const seriesPerWorkspace = await rows<{ workspace_id: string; name: string; series: number }>(
    database,
    sql`select w.id as workspace_id, w.name, count(s.id)::int as series from workspaces w left join series s on s.workspace_id = w.id and s.deleted_at is null
        where coalesce((w.settings->>'system')::boolean, false) = false group by w.id, w.name order by series desc limit 50`,
  );

  // Unit economics
  const [price] = await rows<{ pack_paise: number; purchased_ms: number }>(
    database,
    sql`select coalesce((select sum(taxable_paise) from invoices where razorpay_order_id is not null and razorpay_subscription_id is null), 0)::bigint as pack_paise,
               coalesce((select sum(delta_ms) from credit_ledger where reason = 'purchase'), 0)::bigint as purchased_ms`,
  );
  const purchasedMinutes = Number(price.purchased_ms) / 60_000;
  // Effective price per credit-minute: what packs actually sold for, else the list price.
  const pricePerCreditMinute = purchasedMinutes > 0 ? Number(price.pack_paise) / purchasedMinutes : PLANS.credit_tiers[PLANS.credit_unit];
  const cost = await rows<{ month: string; llm: number; tts: number; media: number; loc_llm: number }>(
    database,
    sql`select month::text as month, sum(llm_paise)::bigint as llm, sum(tts_paise)::bigint as tts, sum(media_paise)::bigint as media, sum(loc_llm_paise)::bigint as loc_llm
        from kpi_cost_monthly where month >= ${since}::date group by month`,
  );
  const revenue = await rows<{ month: string; revenue: number }>(
    database,
    sql`select month::text as month, sum(revenue_paise)::bigint as revenue from kpi_revenue_monthly where month >= ${since}::date group by month`,
  );
  const monthsSet = new Set([...cost.map((c) => c.month), ...revenue.map((r) => r.month), ...[...usageMap.values()].map((u) => u.month)]);
  const economics: MonthEconomics[] = [...monthsSet].sort().reverse().map((month) => {
    const c = cost.find((x) => x.month === month);
    const rev = Number(revenue.find((x) => x.month === month)?.revenue ?? 0);
    const u = [...usageMap.values()].filter((x) => x.month === month);
    const dubbed = u.reduce((a, x) => a + x.dubbed_minutes, 0);
    const creditMin = u.reduce((a, x) => a + x.credit_minutes, 0);
    const llm = Number(c?.llm ?? 0);
    const tts = Number(c?.tts ?? 0);
    const media = Number(c?.media ?? 0);
    const locCost = tts + media + Number(c?.loc_llm ?? 0);
    const locRevenue = Math.round(creditMin * pricePerCreditMinute);
    return {
      month,
      revenue_paise: rev,
      loc_revenue_paise: locRevenue,
      llm_paise: llm,
      tts_paise: tts,
      media_paise: media,
      loc_cost_paise: locCost,
      dubbed_minutes: Math.round(dubbed * 100) / 100,
      credit_minutes: Math.round(creditMin * 100) / 100,
      vendor_cost_per_min_paise: dubbed > 0 ? Math.round(locCost / dubbed) : null,
      loc_revenue_per_min_paise: dubbed > 0 ? Math.round(locRevenue / dubbed) : null,
      margin_per_min_paise: dubbed > 0 ? Math.round((locRevenue - locCost) / dubbed) : null,
      loc_gross_margin_pct: locRevenue > 0 ? pct(locRevenue - locCost, locRevenue) : null,
      gross_margin_pct: rev > 0 ? pct(rev - llm - tts - media, rev) : null,
    };
  });
  const seriesCost = await rows<{ series_id: string; title: string | null; workspace: string; llm_paise: number; tts_paise: number; episodes: number }>(
    database,
    sql`select c.series_id, coalesce(s.title, left(s.concept, 60)) as title, w.name as workspace, c.llm_paise::bigint as llm_paise, c.tts_paise::bigint as tts_paise, c.episodes
        from kpi_series_cost c join series s on s.id = c.series_id join workspaces w on w.id = c.workspace_id
        where c.llm_paise + c.tts_paise > 0 order by c.llm_paise + c.tts_paise desc limit 25`,
  );

  // Compliance
  const [ex] = await rows<{ total: number; with_manifest: number }>(
    database,
    sql`select count(*)::int as total, count(*) filter (where has_manifest)::int as with_manifest from kpi_compliance_exports`,
  );
  const [tk] = await rows<{ closed: number; met: number; open: number }>(
    database,
    sql`select count(*) filter (where status <> 'open')::int as closed, count(*) filter (where sla_met)::int as met, count(*) filter (where status = 'open')::int as open from kpi_takedown_sla`,
  );

  return {
    activation,
    quality,
    usage: { by_workspace_month: [...usageMap.values()].map((u) => ({ ...u, dubbed_minutes: Math.round(u.dubbed_minutes * 100) / 100, credit_minutes: Math.round(u.credit_minutes * 100) / 100 })), series_per_workspace: seriesPerWorkspace },
    economics,
    price_per_credit_minute_paise: Math.round(pricePerCreditMinute),
    series_cost: seriesCost.map((r) => ({ ...r, llm_paise: Number(r.llm_paise), tts_paise: Number(r.tts_paise), per_episode_paise: r.episodes ? Math.round((Number(r.llm_paise) + Number(r.tts_paise)) / r.episodes) : null })),
    compliance: {
      exports: ex.total,
      exports_with_manifest: ex.with_manifest,
      manifest_pct: pct(ex.with_manifest, ex.total),
      takedowns_closed: tk.closed,
      takedowns_on_time: tk.met,
      takedown_sla_pct: pct(tk.met, tk.closed),
      takedowns_open: tk.open,
    },
  };
}
export type KpiReport = Awaited<ReturnType<typeof kpiReport>>;
