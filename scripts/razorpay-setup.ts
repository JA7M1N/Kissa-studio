/**
 * Create Razorpay plans for every paid plan in config/plans.json (GST-inclusive amounts,
 * per seat for per-seat plans) and write config/razorpay-plans.json. Existing entries are
 * kept, so re-running only adds what is missing. Use test-mode keys first.
 * Usage: pnpm razorpay:setup
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PAID_PLANS, PLANS, withGst } from "@/lib/billing/plans";
import { razorpay } from "@/lib/server/billing/razorpay";

const file = path.join(process.cwd(), "config", "razorpay-plans.json");
const map = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
const id = process.env.RAZORPAY_KEY_ID;
const secret = process.env.RAZORPAY_KEY_SECRET;
if (!id || !secret) {
  console.error("Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET (test mode first).");
  process.exit(1);
}
const rz = razorpay(id, secret);

async function main() {
  for (const code of PAID_PLANS) {
    const p = PLANS.plans[code];
    const variants: ["monthly" | "yearly", number][] = [["monthly", p.price_paise]];
    if (p.yearly_price_paise) variants.push(["yearly", p.yearly_price_paise]);
    for (const [period, net] of variants) {
      const k = `${code}:${period}`;
      if (map[k]) continue;
      const plan = await rz.createPlan({
        period,
        interval: 1,
        item: {
          name: `Kissa ${p.name}${p.per_seat ? " (per seat)" : ""}`,
          amount: withGst(net),
          currency: "INR",
          description: "Price includes 18% GST",
        },
        notes: { plan: code },
      });
      map[k] = plan.id;
      console.log(`${k} -> ${plan.id}`);
    }
  }
  writeFileSync(file, JSON.stringify(map, null, 2) + "\n");
  console.log(`Wrote ${file}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
