import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { securityHeaders } from "./lib/security-headers";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

const base = { supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL || undefined, dev: process.env.NODE_ENV !== "production" };

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      // Everything except client review pages: never framed.
      { source: "/((?!r/).*)", headers: securityHeaders(base) },
      // Client review pages (/r/<token>) may be framed by the app itself.
      { source: "/r/:path*", headers: securityHeaders({ ...base, frameAncestors: "'self'" }) },
    ];
  },
};

export default withNextIntl(nextConfig);
