import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  const base = process.env.APP_URL ?? "http://localhost:3000";
  return {
    rules: [{ userAgent: "*", allow: ["/", "/hi", "/hook-checker"], disallow: ["/w/", "/api/", "/admin/", "/onboarding/", "/r/", "/invite/"] }],
    sitemap: `${base}/sitemap.xml`,
  };
}
