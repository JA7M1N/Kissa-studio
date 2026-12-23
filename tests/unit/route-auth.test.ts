import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Prompt 20 security check: every API route handler is wrapped in handler() (typed errors,
 * no stack traces leak) and authenticates the caller, unless it is on the public allowlist
 * below with the reason it is safe.
 */
const ROOT = path.resolve(__dirname, "../../app/api");

const PUBLIC_ROUTES: Record<string, string> = {
  "health/route.ts": "liveness probe; returns no data",
  "hook-check/route.ts": "public Hook Checker; Turnstile + per-IP daily limit",
  "leads/route.ts": "landing-page demo form; Zod-validated, per-email limit",
  "report/route.ts": "public takedown report form (IT Rules); rate limited",
  "review/[token]/comments/route.ts": "client review link; the token is the credential",
  "webhooks/razorpay/route.ts": "Razorpay webhook; HMAC signature verified",
  "webhooks/sync/route.ts": "lip-sync vendor webhook; signature verified",
};

/** Routes outside handler(): must be trivial and data-free. */
const UNWRAPPED_OK = new Set(["health/route.ts"]);

const AUTH_HELPERS = /\b(workspaceContext|workspaceContextWith|actorFor|requireUser|adminApiContext|requirePlatformAdmin)\(/;
const METHOD_EXPORT = /^export\s+(?:const|async function|function)\s+(GET|POST|PUT|PATCH|DELETE)\b(.*)$/gm;

function routes(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) routes(p, out);
    else if (name === "route.ts") out.push(path.relative(ROOT, p).split(path.sep).join("/"));
  }
  return out.sort();
}

const all = routes(ROOT);

describe("API route auth enumeration", () => {
  it("finds the API routes", () => {
    expect(all.length).toBeGreaterThan(50);
  });

  it.each(all)("%s is wrapped in handler()", (rel) => {
    if (UNWRAPPED_OK.has(rel)) return;
    const src = readFileSync(path.join(ROOT, rel), "utf8");
    const methods = [...src.matchAll(METHOD_EXPORT)];
    expect(methods.length, "exports at least one HTTP method").toBeGreaterThan(0);
    for (const m of methods) expect(m[2], `${m[1]} must be \`= handler(...)\``).toMatch(/^\s*=\s*handler\b/);
  });

  it.each(all)("%s authenticates or is an allowlisted public route", (rel) => {
    const src = readFileSync(path.join(ROOT, rel), "utf8");
    if (PUBLIC_ROUTES[rel]) return;
    expect(src, "call workspaceContext/actorFor/requireUser/adminApiContext, or add to PUBLIC_ROUTES with a reason").toMatch(AUTH_HELPERS);
  });

  it("allowlist has no stale entries", () => {
    for (const rel of Object.keys(PUBLIC_ROUTES)) expect(all, `${rel} no longer exists`).toContain(rel);
  });

  it("admin routes all require platform staff", () => {
    for (const rel of all.filter((r) => r.startsWith("admin/"))) {
      expect(readFileSync(path.join(ROOT, rel), "utf8"), rel).toMatch(/adminApiContext\(|requirePlatformAdmin\(/);
    }
  });
});
