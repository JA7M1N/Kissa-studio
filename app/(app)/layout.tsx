import { NextIntlClientProvider } from "next-intl";
import { getLocale } from "next-intl/server";

/** Signed-in app: UI strings in the user's chosen language (en or hi). */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocale();
  return (
    <NextIntlClientProvider>
      <div lang={locale} className={locale === "hi" ? "ui-hi" : undefined}>{children}</div>
    </NextIntlClientProvider>
  );
}
