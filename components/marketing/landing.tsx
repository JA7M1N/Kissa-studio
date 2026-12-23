import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { Locale } from "@/i18n/config";
import { pricingRows, rupees } from "@/lib/billing/pricing-table";
import { Button } from "@/components/ui/button";
import { BeatMapMock } from "./beat-map-mock";
import { DemoForm, type DemoStrings } from "./demo-form";
import { SiteHeader } from "./site-header";

type Item = { title: string; body: string };

const LANGUAGE_GRID = [
  { code: "hi", native: "हिन्दी", en: "Hindi" },
  { code: "hinglish", native: "Hinglish", en: "Roman or Devanagari" },
  { code: "en-IN", native: "English", en: "Indian English" },
  { code: "ta", native: "தமிழ்", en: "Tamil" },
  { code: "te", native: "తెలుగు", en: "Telugu" },
  { code: "kn", native: "ಕನ್ನಡ", en: "Kannada" },
  { code: "bn", native: "বাংলা", en: "Bengali" },
  { code: "mr", native: "मराठी", en: "Marathi" },
  { code: "ml", native: "മലയാളം", en: "Malayalam" },
  { code: "gu", native: "ગુજરાતી", en: "Gujarati" },
  { code: "pa", native: "ਪੰਜਾਬੀ", en: "Punjabi" },
  { code: "or", native: "ଓଡ଼ିଆ", en: "Odia" },
];

function Section({ id, title, sub, children }: { id?: string; title: string; sub?: string; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={id ? `${id}-title` : undefined} className="mx-auto max-w-6xl scroll-mt-16 px-4 py-16">
      <h2 id={id ? `${id}-title` : undefined} className="text-2xl font-semibold tracking-tight md:text-3xl">{title}</h2>
      {sub && <p className="mt-2 max-w-2xl text-muted-foreground">{sub}</p>}
      <div className="mt-8">{children}</div>
    </section>
  );
}

function Cards({ items, cols = 3 }: { items: Item[]; cols?: 2 | 3 | 4 }) {
  const grid = { 2: "md:grid-cols-2", 3: "md:grid-cols-3", 4: "md:grid-cols-2 lg:grid-cols-4" }[cols];
  return (
    <ul className={`grid gap-4 ${grid}`}>
      {items.map((it) => (
        <li key={it.title} className="rounded-xl border bg-card p-5">
          <h3 className="font-semibold">{it.title}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{it.body}</p>
        </li>
      ))}
    </ul>
  );
}

export async function Landing({ locale, calLink }: { locale: Locale; calLink?: string }) {
  const [t, c, d, e] = await Promise.all([
    getTranslations({ locale, namespace: "landing" }),
    getTranslations({ locale, namespace: "common" }),
    getTranslations({ locale, namespace: "demo" }),
    getTranslations({ locale, namespace: "errors" }),
  ]);
  const how = t.raw("how") as Item[];
  const rows = pricingRows();
  const demo: DemoStrings = {
    ...(Object.fromEntries(["title", "intro", "name", "email", "phone", "studio", "role", "platforms", "platformsHint", "volume", "languages", "submit", "thanks", "calendar"].map((k) => [k, d(k)])) as Omit<DemoStrings, "errors" | "loading">),
    loading: c("loading"),
    errors: { RATE_LIMITED: e("RATE_LIMITED"), VALIDATION: e("VALIDATION"), INTERNAL: e("INTERNAL"), network: e("network") },
  };
  return (
    // Hindi uses system Devanagari fonts here (every phone has one); Noto would add ~200 KB to the first paint.
    <div lang={locale}>
      <SiteHeader locale={locale} />
      <main>
        <section className="mx-auto grid max-w-6xl items-center gap-10 px-4 py-16 md:grid-cols-2 md:py-24">
          <div>
            <h1 className="text-4xl font-semibold tracking-tight md:text-5xl">{t("heroTitle")}</h1>
            <p className="mt-4 text-xl text-muted-foreground">{t("heroSub")}</p>
            <p className="mt-3 text-sm text-muted-foreground">{t("heroNote")}</p>
            <div className="mt-6 flex flex-wrap gap-3">
              <Button asChild size="lg"><Link href="/login">{c("startFree")}</Link></Button>
              <Button asChild size="lg" variant="outline"><Link href="#demo">{c("bookDemo")}</Link></Button>
            </div>
            <p className="mt-4 text-sm">
              <Link className="underline underline-offset-4" href="/hook-checker">{t("tryHookChecker")} →</Link>
            </p>
          </div>
          <BeatMapMock alt={t("screenshotAlt")} />
        </section>

        <div className="border-y bg-muted/40">
          <Section title={t("problemTitle")}>
            <Cards items={t.raw("problems") as Item[]} />
          </Section>
        </div>

        <Section id="how" title={t("howTitle")}>
          <ol className="grid gap-4 md:grid-cols-3">
            {how.map((it, i) => (
              <li key={it.title} className="rounded-xl border bg-card p-5">
                <span className="text-xs font-semibold text-muted-foreground">{i + 1} / {how.length}</span>
                <h3 className="font-semibold">{it.title}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{it.body}</p>
              </li>
            ))}
          </ol>
        </Section>

        <div className="border-y bg-muted/40">
          <Section title={t("formatTitle")}>
            <Cards items={t.raw("format") as Item[]} cols={4} />
          </Section>
        </div>

        <Section title={t("languagesTitle")} sub={t("languagesSub")}>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-6">
            {LANGUAGE_GRID.map((l) => (
              // System fonts here: loading ten Noto families for one grid costs ~1 MB on mobile.
              <li key={l.code} className="rounded-lg border p-3 text-center">
                <span lang={l.code === "hinglish" || l.code === "en-IN" ? "en" : l.code} className="block text-lg font-semibold">{l.native}</span>
                <span lang="en" className="text-xs text-muted-foreground">{l.en}</span>
              </li>
            ))}
          </ul>
        </Section>

        <div className="border-y bg-muted/40">
          <Section title={t("complianceTitle")}>
            <Cards items={t.raw("compliance") as Item[]} />
          </Section>
        </div>

        <Section title={t("creditTitle")}>
          <p className="max-w-3xl text-lg text-muted-foreground">{t("creditBody")}</p>
        </Section>

        <div className="border-y bg-muted/40">
          <Section id="pricing" title={t("pricingTitle")} sub={t("pricingSub")}>
            <ul className="grid gap-4 md:grid-cols-2 lg:grid-cols-5" data-testid="pricing">
              {rows.map((r) => (
                <li key={r.code} className={`flex flex-col rounded-xl border bg-card p-5 ${r.highlight ? "border-foreground shadow-md" : ""}`}>
                  <h3 className="font-semibold" lang="en">{r.pricePaise === 0 ? t("freePlan") : r.name}</h3>
                  <p className="mt-2 text-2xl font-semibold tabular-nums">
                    {rupees(r.pricePaise)}
                    <span className="text-sm font-normal text-muted-foreground">{r.perSeat ? t("perSeat") : t("perMonth")}</span>
                  </p>
                  <ul className="mt-4 space-y-1 text-sm text-muted-foreground">
                    {r.maxActiveSeries === 0 ? (
                      <li>{t("hookCheckerOnly")}</li>
                    ) : (
                      <>
                        <li>{r.perSeat ? t("customSeats", { n: r.minSeats }) : r.seats ? t("seats", { n: r.seats }) : t("customSeats", { n: r.minSeats })}</li>
                        <li>{r.maxActiveSeries === null ? t("unlimitedSeries") : t("activeSeries", { n: r.maxActiveSeries })}</li>
                        <li>{r.languages === "all" ? t("allLanguages") : t("languagesIncluded", { n: r.languages })}</li>
                        {r.features.map((f) => <li key={f}>{t(`featureNames.${f}`)}</li>)}
                        {r.includedMinutes > 0 && <li>{t("minutesIncluded", { n: r.includedMinutes })}</li>}
                      </>
                    )}
                  </ul>
                </li>
              ))}
            </ul>
          </Section>
        </div>

        <Section id="faq" title={t("faqTitle")}>
          <div className="space-y-3">
            {(t.raw("faq") as { q: string; a: string }[]).map((f) => (
              <details key={f.q} className="rounded-lg border p-4">
                <summary className="cursor-pointer font-medium">{f.q}</summary>
                <p className="mt-2 text-sm text-muted-foreground">{f.a}</p>
              </details>
            ))}
          </div>
        </Section>

        <div className="border-t bg-muted/40">
          <Section id="demo" title={t("ctaTitle")} sub={t("ctaSub")}>
            <div className="grid gap-8 md:grid-cols-2">
              <div className="space-y-4">
                <Button asChild size="lg"><Link href="/login">{c("startFree")}</Link></Button>
                {calLink && (
                  <p>
                    <a className="underline underline-offset-4" href={calLink} target="_blank" rel="noopener noreferrer">{d("calendar")} →</a>
                  </p>
                )}
              </div>
              <DemoForm locale={locale} s={demo} />
            </div>
          </Section>
        </div>
      </main>
      <footer className="mx-auto flex max-w-6xl flex-wrap items-center gap-4 px-4 py-8 text-sm text-muted-foreground">
        <span>© Kissa Studio. {t("footer")}</span>
        <Link className="underline underline-offset-4" href="/report">{t("report")}</Link>
        <Link className="underline underline-offset-4" href="/terms" lang="en">Terms</Link>
        <Link className="underline underline-offset-4" href="/privacy" lang="en">Privacy</Link>
        <Link className="underline underline-offset-4" href="/ai-disclosure" lang="en">AI disclosure</Link>
        <Link className="underline underline-offset-4" href={locale === "hi" ? "/" : "/hi"} lang={locale === "hi" ? "en" : "hi"}>
          {locale === "hi" ? t("englishVersion") : t("hindiVersion")}
        </Link>
      </footer>
    </div>
  );
}
