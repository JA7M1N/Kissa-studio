import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Landing } from "@/components/marketing/landing";

export const dynamic = "force-static";
export const revalidate = 3600;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations({ locale: "hi", namespace: "landing" });
  return {
    title: t("metaTitle"),
    description: t("metaDescription"),
    alternates: { canonical: "/hi", languages: { "en-IN": "/", "hi-IN": "/hi" } },
    openGraph: { title: t("metaTitle"), description: t("metaDescription"), type: "website", locale: "hi_IN", url: "/hi" },
    twitter: { card: "summary_large_image", title: t("metaTitle"), description: t("metaDescription") },
  };
}

export default function HindiHome() {
  return <Landing locale="hi" calLink={process.env.CAL_LINK || undefined} />;
}
