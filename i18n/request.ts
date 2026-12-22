import { cookies, headers } from "next/headers";
import { getRequestConfig } from "next-intl/server";
import { isLocale, LOCALE_COOKIE, pickLocale } from "./config";

export default getRequestConfig(async ({ locale: explicit }) => {
  let locale = isLocale(explicit) ? explicit : undefined;
  if (!locale) {
    const [jar, h] = await Promise.all([cookies(), headers()]);
    locale = pickLocale(jar.get(LOCALE_COOKIE)?.value, h.get("accept-language"));
  }
  return { locale, messages: (await import(`../messages/${locale}.json`)).default, timeZone: "Asia/Kolkata" };
});
