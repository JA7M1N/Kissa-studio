import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { Locale } from "@/i18n/config";
import { Button } from "@/components/ui/button";

/** Marketing header. `locale` is explicit so pages can render statically. */
export async function SiteHeader({ locale }: { locale: Locale }) {
  const [t, c, l] = await Promise.all([
    getTranslations({ locale, namespace: "nav" }),
    getTranslations({ locale, namespace: "common" }),
    getTranslations({ locale, namespace: "landing" }),
  ]);
  const home = locale === "hi" ? "/hi" : "/";
  return (
    <header className="sticky top-0 z-20 border-b bg-background/90 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4">
        <Link href={home} className="font-bold tracking-tight">Kissa Studio</Link>
        <nav aria-label="Main" className="hidden gap-1 text-sm md:flex">
          <Link className="rounded px-2 py-1 hover:bg-muted" href={`${home === "/" ? "" : home}#how`}>{t("features")}</Link>
          <Link className="rounded px-2 py-1 hover:bg-muted" href={`${home === "/" ? "" : home}#pricing`}>{t("pricing")}</Link>
          <Link className="rounded px-2 py-1 hover:bg-muted" href={`${home === "/" ? "" : home}#faq`}>{t("faq")}</Link>
          <Link className="rounded px-2 py-1 hover:bg-muted" href="/hook-checker">{t("hookChecker")}</Link>
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <Link className="text-sm underline-offset-4 hover:underline" href={locale === "hi" ? "/" : "/hi"} hrefLang={locale === "hi" ? "en" : "hi"} lang={locale === "hi" ? "en" : "hi"}>
            {locale === "hi" ? l("englishVersion") : l("hindiVersion")}
          </Link>
          <Button asChild variant="ghost" size="sm">
            <Link href="/login">{c("signIn")}</Link>
          </Button>
          <Button asChild size="sm">
            <Link href="/login">{c("startFree")}</Link>
          </Button>
        </div>
      </div>
    </header>
  );
}
