import { NextIntlClientProvider } from "next-intl";
import { getLocale } from "next-intl/server";

/** Public tools (no login): UI language from the visitor's cookie or browser. */
export default async function PublicLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocale();
  return (
    <NextIntlClientProvider>
      <div lang={locale} className={locale === "hi" ? "ui-hi" : undefined}>{children}</div>
    </NextIntlClientProvider>
  );
}
