import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { SiteHeader } from "@/components/marketing/site-header";
import { ShareButton } from "@/components/hookcheck/share-button";
import { Button } from "@/components/ui/button";
import { isLocale } from "@/i18n/config";
import { languageLabel } from "@/lib/hookcheck";
import { getHookResult } from "@/lib/server/public-tools";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ left?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const r = await getHookResult(id);
  const t = await getTranslations({ locale: "en", namespace: "hookChecker" });
  if (!r) return { title: t("resultTitle"), robots: { index: false } };
  const line = t("cardLine", { score: r.overall });
  return { title: line, description: t("ctaSub"), robots: { index: false }, openGraph: { title: line, description: t("ctaSub") }, twitter: { card: "summary_large_image", title: line } };
}

function Score({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border bg-card p-5 text-center">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className={`text-4xl font-semibold tabular-nums ${value >= 7 ? "text-emerald-700" : value <= 3 ? "text-destructive" : "text-amber-700"}`}>
        {Number.isInteger(value) ? value : value.toFixed(1)}
        <span className="text-base text-muted-foreground">/10</span>
      </p>
    </div>
  );
}

export default async function HookResultPage({ params, searchParams }: Props) {
  const [{ id }, { left }] = await Promise.all([params, searchParams]);
  const r = await getHookResult(id);
  if (!r) notFound();
  const locale = await getLocale();
  const t = await getTranslations("hookChecker");
  const remaining = left !== undefined && /^\d+$/.test(left) ? Number(left) : null;
  return (
    <>
      <SiteHeader locale={isLocale(locale) ? locale : "en"} />
      <main className="mx-auto max-w-3xl space-y-6 px-4 py-10">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">{t("resultTitle")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {r.language ? languageLabel(r.language) : ""}{r.episode_number ? ` · Ep ${r.episode_number}` : ""}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Score label={t("hook")} value={r.hook} />
          <Score label={t("cliffhanger")} value={r.cliffhanger} />
        </div>
        {r.detail ? (
          <div className="space-y-4">
            <div className="grid gap-3 text-sm sm:grid-cols-2">
              <p className="script-text rounded-lg border p-3"><strong>{t("hook")}:</strong> {r.detail.hook.reason}</p>
              <p className="script-text rounded-lg border p-3"><strong>{t("cliffhanger")}:</strong> {r.detail.cliffhanger.reason}</p>
            </div>
            <section aria-labelledby="fixes">
              <h2 id="fixes" className="text-lg font-semibold">{t("fixes")}</h2>
              <ol className="script-text mt-2 list-decimal space-y-2 pl-5">
                {r.detail.top_3_fixes.map((f, i) => <li key={i}>{f}</li>)}
              </ol>
            </section>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t("purged")}</p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <ShareButton label={t("share")} copied={t("copied")} text={t("cardLine", { score: r.overall })} />
          <Button asChild variant="ghost"><Link href="/hook-checker">{t("tryAgain")}</Link></Button>
          {remaining !== null && <span className="text-sm text-muted-foreground">{t("remaining", { n: remaining })}</span>}
        </div>
        <div className="rounded-xl border bg-muted/40 p-6">
          <Button asChild size="lg"><Link href="/login?next=/onboarding/workspace">{t("cta")}</Link></Button>
          <p className="mt-2 text-sm text-muted-foreground">{t("ctaSub")}</p>
        </div>
      </main>
    </>
  );
}
