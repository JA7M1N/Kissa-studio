/**
 * Plans, entitlements, credit maths and GST (pure, client-safe). Amounts in paise, durations
 * in ms. A credit is one dub_ai minute; other tiers cost proportionally more or less.
 */
import plansJson from "@/config/plans.json";

export type PlanCode = "free_hookcheck" | "writer" | "writer_pro" | "studio" | "studio_unlimited";
export type FeatureKey = "style_memory" | "review_links" | "localization" | "lipsync";
export type CreditTier = "subtitles_only" | "dub_ai" | "dub_human_qa" | "lipsync";

export interface PlanDef {
  name: string;
  price_paise: number;
  yearly_price_paise?: number;
  interval: "monthly" | "yearly" | null;
  seats: number | null;
  min_seats: number;
  per_seat: boolean;
  max_active_series: number | null;
  languages: string[] | "all";
  features: Record<FeatureKey, boolean>;
  included_minutes: number;
}

export interface PlansConfig {
  gst_rate_bp: number;
  plans: Record<PlanCode, PlanDef>;
  trial: {
    days: number;
    features_of: PlanCode;
    seats: number;
    minutes: number;
    llm_budget_paise: number;
  };
  credit_tiers: Record<CreditTier, number>;
  credit_unit: CreditTier;
  packs: { code: string; minutes: number; discount_bp: number }[];
}

export const PLANS = plansJson as unknown as PlansConfig;
export const PLAN_CODES = Object.keys(PLANS.plans) as PlanCode[];
export const PAID_PLANS = PLAN_CODES.filter((c) => PLANS.plans[c].price_paise > 0);

export interface Entitlements {
  plan: PlanCode | "trial";
  trial: boolean;
  trialEndsAt: string | null;
  maxSeats: number | null;
  maxActiveSeries: number | null;
  languages: string[] | "all";
  features: Record<FeatureKey, boolean>;
  includedMinutes: number;
}

/** What a workspace may do right now. An expired trial without a subscription falls back to free. */
export function getEntitlements(
  ws: { plan: string; trial_ends_at?: Date | string | null },
  seats?: number | null,
  now = new Date(),
  cfg: PlansConfig = PLANS,
): Entitlements {
  const trialEnd = ws.trial_ends_at ? new Date(ws.trial_ends_at) : null;
  if (ws.plan === "trial") {
    if (trialEnd && trialEnd > now) {
      const base = cfg.plans[cfg.trial.features_of];
      return {
        plan: "trial",
        trial: true,
        trialEndsAt: trialEnd.toISOString(),
        maxSeats: cfg.trial.seats,
        maxActiveSeries: base.max_active_series,
        languages: base.languages,
        features: { ...base.features },
        includedMinutes: cfg.trial.minutes,
      };
    }
    return {
      ...getEntitlements({ plan: "free_hookcheck" }, null, now, cfg),
      trialEndsAt: trialEnd?.toISOString() ?? null,
    };
  }
  const code = (PLAN_CODES as string[]).includes(ws.plan)
    ? (ws.plan as PlanCode)
    : "free_hookcheck";
  const p = cfg.plans[code];
  return {
    plan: code,
    trial: false,
    trialEndsAt: null,
    maxSeats: p.per_seat ? Math.max(p.min_seats, seats ?? p.min_seats) : p.seats,
    maxActiveSeries: p.max_active_series,
    languages: p.languages,
    features: { ...p.features },
    includedMinutes: p.included_minutes,
  };
}

export function languageAllowed(e: Entitlements, lang: string) {
  return e.languages === "all" || e.languages.includes(lang);
}

/** Usage is billed per finished minute, rounded up to the next 6 seconds. */
export function billableMs(ms: number) {
  return Math.ceil(Math.max(0, ms) / 6000) * 6000;
}

/** Credit-ms a job of `ms` costs in `tier` (1 credit-minute = 1 dub_ai minute). */
export function creditCost(ms: number, tier: CreditTier, cfg: PlansConfig = PLANS) {
  return Math.round((billableMs(ms) * cfg.credit_tiers[tier]) / cfg.credit_tiers[cfg.credit_unit]);
}

export function packPrice(code: string, cfg: PlansConfig = PLANS) {
  const p = cfg.packs.find((x) => x.code === code);
  if (!p) return null;
  const unit = cfg.credit_tiers[cfg.credit_unit];
  const net = Math.round((p.minutes * unit * (10_000 - p.discount_bp)) / 10_000);
  return { ...p, net_paise: net, gross_paise: withGst(net, cfg) };
}

export function planPrice(
  code: PlanCode,
  seats: number,
  interval: "monthly" | "yearly" = "monthly",
  cfg: PlansConfig = PLANS,
) {
  const p = cfg.plans[code];
  const unit = interval === "yearly" && p.yearly_price_paise ? p.yearly_price_paise : p.price_paise;
  const net = p.per_seat ? unit * Math.max(p.min_seats, seats) : unit;
  return { net_paise: net, gross_paise: withGst(net, cfg) };
}

export function withGst(net: number, cfg: PlansConfig = PLANS) {
  return Math.round((net * (10_000 + cfg.gst_rate_bp)) / 10_000);
}

// ---------------------------------------------------------------------------
// GST
// ---------------------------------------------------------------------------

/** GSTIN: 2-digit state code + PAN + entity + Z + checksum. */
export const GSTIN_RE = /^[0-3][0-9][A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function stateFromGstin(gstin: string | null | undefined) {
  return gstin && GSTIN_RE.test(gstin.toUpperCase()) ? gstin.slice(0, 2) : null;
}

export interface GstSplit {
  taxable_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  igst_paise: number;
  total_paise: number;
  intra_state: boolean;
  place_of_supply: string | null;
}

/**
 * Split a GST-inclusive amount. Same state as the business (by the customer's GSTIN state,
 * else their billing state code) -> CGST + SGST (9% + 9%); otherwise IGST 18%.
 */
export function gstSplit(
  totalInclusive: number,
  businessState: string,
  customer: { gstin?: string | null; state?: string | null },
  cfg: PlansConfig = PLANS,
): GstSplit {
  const pos =
    stateFromGstin(customer.gstin) ?? (customer.state ? customer.state.padStart(2, "0") : null);
  const taxable = Math.round((totalInclusive * 10_000) / (10_000 + cfg.gst_rate_bp));
  const tax = totalInclusive - taxable;
  const intra = pos === null ? true : pos === businessState.padStart(2, "0");
  if (intra) {
    const cgst = Math.floor(tax / 2);
    return {
      taxable_paise: taxable,
      cgst_paise: cgst,
      sgst_paise: tax - cgst,
      igst_paise: 0,
      total_paise: totalInclusive,
      intra_state: true,
      place_of_supply: pos ?? businessState,
    };
  }
  return {
    taxable_paise: taxable,
    cgst_paise: 0,
    sgst_paise: 0,
    igst_paise: tax,
    total_paise: totalInclusive,
    intra_state: false,
    place_of_supply: pos,
  };
}

/** Indian financial year label for invoice numbers, e.g. 2026-27 (FY starts 1 April, IST). */
export function financialYear(d: Date) {
  const ist = new Date(d.getTime() + 330 * 60_000);
  const y = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return `${y}-${String((y + 1) % 100).padStart(2, "0")}`;
}

export const formatInr = (paise: number) =>
  `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
export const formatMinutes = (ms: number) =>
  `${(ms / 60_000).toLocaleString("en-IN", { maximumFractionDigits: 1 })} min`;
