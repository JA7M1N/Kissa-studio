import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  const base = process.env.APP_URL ?? "http://localhost:3000";
  const languages = { "en-IN": `${base}/`, "hi-IN": `${base}/hi` };
  return [
    { url: `${base}/`, changeFrequency: "weekly", priority: 1, alternates: { languages } },
    { url: `${base}/hi`, changeFrequency: "weekly", priority: 0.9, alternates: { languages } },
    { url: `${base}/hook-checker`, changeFrequency: "monthly", priority: 0.8 },
    { url: `${base}/report`, changeFrequency: "yearly", priority: 0.3 },
  ];
}
