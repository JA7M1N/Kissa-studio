/** Landing-page pricing rows, generated from config/plans.json (client-safe). */
import { PLANS, PLAN_CODES, type FeatureKey, type PlanCode, type PlansConfig } from "./plans";

export interface PricingRow {
  code: PlanCode;
  name: string;
  /** Monthly price in paise, excl. GST. Per seat when perSeat. */
  pricePaise: number;
  perSeat: boolean;
  seats: number | null;
  minSeats: number;
  maxActiveSeries: number | null;
  languages: number | "all";
  features: FeatureKey[];
  includedMinutes: number;
  highlight: boolean;
}

const FEATURE_ORDER: FeatureKey[] = ["review_links", "style_memory", "localization", "lipsync"];

export function pricingRows(config: PlansConfig = PLANS): PricingRow[] {
  return (Object.keys(config.plans) as PlanCode[])
    .filter((c) => config !== PLANS || PLAN_CODES.includes(c))
    .map((code): PricingRow => {
      const p = config.plans[code];
      return {
        code,
        name: p.name,
        pricePaise: p.price_paise,
        perSeat: p.per_seat,
        seats: p.seats,
        minSeats: p.min_seats,
        maxActiveSeries: p.max_active_series,
        languages: p.languages === "all" ? ("all" as const) : p.languages.length,
        features: FEATURE_ORDER.filter((f) => p.features[f]),
        includedMinutes: p.included_minutes,
        highlight: code === "studio",
      };
    })
    .sort((a, b) => a.pricePaise - b.pricePaise);
}

/** ₹1,234 (no paise when whole rupees). */
export function rupees(paise: number) {
  const r = paise / 100;
  return `₹${r.toLocaleString("en-IN", { maximumFractionDigits: Number.isInteger(r) ? 0 : 2 })}`;
}
