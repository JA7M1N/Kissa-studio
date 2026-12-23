/** /admin is invisible to everyone but ADMIN_EMAILS: pages and APIs answer 404. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, statSync, readFileSync } from "node:fs";
import path from "node:path";

const session = vi.hoisted(() => ({ user: null as null | { id: string; email: string } }));
vi.mock("@/lib/server/supabase", () => ({
  supabaseServer: async () => ({ auth: { getUser: async () => ({ data: { user: session.user }, error: session.user ? null : new Error("no session") }) } }),
}));

function files(dir: string, name: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? files(p, name) : f === name ? [p] : [];
  });
}

beforeEach(() => {
  vi.stubEnv("ADMIN_EMAILS", "ops@kissa.test");
  session.user = null;
});

describe("admin protection", () => {
  it("returns 404 from admin APIs to signed-in non-admins", async () => {
    session.user = { id: "00000000-0000-4000-8000-000000000002", email: "writer@studio.test" };
    const { GET } = await import("@/app/api/admin/kpis/route");
    const res = await GET(new Request("http://x/api/admin/kpis"), { params: Promise.resolve({}) } as never);
    expect(res.status).toBe(404);
    const { POST } = await import("@/app/api/admin/jobs/retry/route");
    expect((await POST(new Request("http://x/api/admin/jobs/retry", { method: "POST", body: "{}" }), { params: Promise.resolve({}) } as never)).status).toBe(404);
  });

  it("returns 401 to anonymous callers", async () => {
    const { GET } = await import("@/app/api/admin/kpis/route");
    expect((await GET(new Request("http://x/api/admin/kpis"), { params: Promise.resolve({}) } as never)).status).toBe(401);
  });

  it("renders notFound() for non-admin pages and lets admins in", async () => {
    const { adminPageContext } = await import("@/lib/server/authz");
    session.user = { id: "00000000-0000-4000-8000-000000000002", email: "writer@studio.test" };
    const err = await adminPageContext().catch((e) => e);
    expect(String(err.digest ?? err.message)).toMatch(/404/);
    session.user = { id: "00000000-0000-4000-8000-000000000003", email: "OPS@kissa.test" };
    await expect(adminPageContext()).resolves.toMatchObject({ email: "OPS@kissa.test" });
  });

  it("every admin API route checks for an admin", () => {
    const routes = files(path.join(process.cwd(), "app/api/admin"), "route.ts");
    expect(routes.length).toBeGreaterThan(5);
    for (const r of routes) expect(readFileSync(r, "utf8"), r).toMatch(/adminApiContext\(\)|requirePlatformAdmin\(\)/);
  });

  it("the admin layout guards every admin page", () => {
    expect(readFileSync(path.join(process.cwd(), "app/(app)/admin/layout.tsx"), "utf8")).toContain("adminPageContext()");
  });
});
