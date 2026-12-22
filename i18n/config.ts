/** UI locales (client-safe). Scripts stay in their own language; this is only the app chrome. */
export const LOCALES = ["en", "hi"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_COOKIE = "NEXT_LOCALE";
export const LOCALE_LABELS: Record<Locale, string> = { en: "English", hi: "हिन्दी" };

export function isLocale(x: unknown): x is Locale {
  return typeof x === "string" && (LOCALES as readonly string[]).includes(x);
}

/** Cookie first, then the browser's Accept-Language (hi wins only if it comes before en). */
export function pickLocale(cookie: string | undefined, acceptLanguage: string | null | undefined): Locale {
  if (isLocale(cookie)) return cookie;
  const langs = (acceptLanguage ?? "")
    .split(",")
    .map((p) => p.split(";")[0].trim().toLowerCase().slice(0, 2))
    .filter(Boolean);
  const hi = langs.indexOf("hi");
  const en = langs.indexOf("en");
  return hi >= 0 && (en < 0 || hi < en) ? "hi" : DEFAULT_LOCALE;
}
