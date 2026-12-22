import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { SiteHeader } from "@/components/marketing/site-header";
import { HookCheckerForm } from "@/components/hookcheck/hook-checker-form";
import { isLocale } from "@/i18n/config";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("hookChecker");
  return {
    title: `${t("title")} · Kissa Studio`,
    description: t("subtitle"),
    alternates: { canonical: "/hook-checker" },
    openGraph: { title: t("title"), description: t("subtitle"), url: "/hook-checker" },
  };
}

export default async function HookCheckerPage() {
  const locale = await getLocale();
  const t = await getTranslations("hookChecker");
  return (
    <>
      <SiteHeader locale={isLocale(locale) ? locale : "en"} />
      <main className="mx-auto max-w-3xl px-4 py-10">
        <h1 className="text-3xl font-semibold tracking-tight">{t("title")}</h1>
        <p className="mt-2 text-muted-foreground">{t("subtitle")}</p>
        <HookCheckerForm siteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || undefined} />
        <p className="mt-6 text-xs text-muted-foreground">{t("privacy")}</p>
      </main>
    </>
  );
}
