import { pricingConfig } from "@/lib/server/admin";

/** Read-only: edit config/*.json and deploy to change prices. */
export default function PricingPage() {
  const c = pricingConfig();
  const block = (title: string, v: unknown) => (
    <section className="space-y-2">
      <h2 className="text-lg font-semibold">{title}</h2>
      <pre className="max-h-96 overflow-auto rounded-md border bg-muted/40 p-3 text-xs">{JSON.stringify(v, null, 2)}</pre>
    </section>
  );
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Pricing config</h1>
      <p className="text-sm text-muted-foreground">Read-only. Change config/*.json and deploy. USD→INR rate: {c.usd_inr}.</p>
      {block("Plans and credits (config/plans.json)", c.plans)}
      {block("LLM prices, paise per 1M tokens (config/llm-pricing.json)", c.llm)}
      {block("TTS prices (config/tts-pricing.json)", c.tts)}
      {block("Lip-sync prices (config/lipsync-pricing.json)", c.lipsync)}
    </div>
  );
}
