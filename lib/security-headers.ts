/**
 * Security headers for every response (next.config.ts). The CSP allows exactly the third
 * parties the app loads: Supabase, Razorpay Checkout, PostHog, Sentry, Cloudflare Turnstile
 * and R2 signed URLs. Next.js inlines small bootstrap scripts, so script-src needs
 * 'unsafe-inline' (no nonces: pages stay static); everything else is locked down.
 */
export interface CspOptions {
  supabaseUrl?: string;
  dev?: boolean;
  /** Review pages may be framed by the app itself; everything else can't be framed. */
  frameAncestors?: "'none'" | "'self'";
}

export function contentSecurityPolicy(o: CspOptions = {}): string {
  const supabase = o.supabaseUrl ? new URL(o.supabaseUrl).origin : "https://*.supabase.co";
  const supabaseWs = supabase.replace(/^http/, "ws");
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'unsafe-inline'", ...(o.dev ? ["'unsafe-eval'"] : []), "https://checkout.razorpay.com", "https://challenges.cloudflare.com", "https://*.posthog.com"],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:", "https:"],
    "font-src": ["'self'", "data:"],
    "media-src": ["'self'", "blob:", "https://*.r2.cloudflarestorage.com", supabase],
    "connect-src": [
      "'self'",
      supabase,
      supabaseWs,
      "https://*.r2.cloudflarestorage.com",
      "https://*.posthog.com",
      "https://*.ingest.sentry.io",
      "https://*.ingest.us.sentry.io",
      "https://*.ingest.de.sentry.io",
      "https://api.razorpay.com",
      "https://lumberjack.razorpay.com",
      "https://challenges.cloudflare.com",
      ...(o.dev ? ["ws://localhost:*", "http://localhost:*"] : []),
    ],
    "frame-src": ["https://api.razorpay.com", "https://checkout.razorpay.com", "https://challenges.cloudflare.com"],
    "worker-src": ["'self'", "blob:"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": [o.frameAncestors ?? "'none'"],
  };
  const csp = Object.entries(directives).map(([k, v]) => `${k} ${[...new Set(v)].join(" ")}`);
  if (!o.dev) csp.push("upgrade-insecure-requests");
  return csp.join("; ");
}

export function securityHeaders(o: CspOptions = {}): { key: string; value: string }[] {
  const framing = o.frameAncestors === "'self'" ? "SAMEORIGIN" : "DENY";
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy(o) },
    ...(o.dev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" }]),
    { key: "X-Frame-Options", value: framing },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    // Microphone: voice consent recordings. Payment: Razorpay Checkout.
    { key: "Permissions-Policy", value: "camera=(), geolocation=(), microphone=(self), payment=(self \"https://checkout.razorpay.com\" \"https://api.razorpay.com\")" },
  ];
}
