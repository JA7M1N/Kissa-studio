/** Style memory: ingest → retrieve → delete/revoke, on real Postgres + pgvector. */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import * as s from "@/db/schema";
import {
  createStyleConsent,
  deleteStyleFile,
  ingestStyleAssets,
  listStyleLibrary,
  prepareStyleUploads,
  purgeRevokedConsent,
  queueStyleAssets,
  retrieveStyleExamples,
  revokeStyleConsent,
} from "@/lib/server/style";
import { memoryStorage } from "@/lib/server/storage";
import type { Gateway } from "@/lib/server/llm/gateway";
import { classifySchema } from "@/lib/schemas/style";
import { AppError } from "@/lib/app-error";
import { createAuthUser, hasTestDb, resetTestDb, testClient } from "../helpers/db";

/** Deterministic 1536-d embedding: bag of character trigrams hashed into buckets. */
function fakeVector(text: string): number[] {
  const v = new Array(1536).fill(0);
  const t = text.normalize("NFC");
  for (let i = 0; i < t.length - 2; i++) {
    let h = 0;
    for (const ch of t.slice(i, i + 3)) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
    v[h % 1536] += 1;
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

function fakeGateway() {
  const calls = { classify: 0, embed: 0 };
  const gw: Pick<Gateway, "generateStructured" | "embed"> = {
    generateStructured: (async (req: { messages: { content: string }[] }) => {
      calls.classify++;
      const json = req.messages[0].content.split("\n").find((l) => l.startsWith("[{"))!;
      const items = (JSON.parse(json) as { i: number; text: string }[]).map((c) => ({
        i: c.i,
        language: /[ऀ-ॿ]/.test(c.text) ? "hi" : "hinglish",
        genre: "revenge",
        scene_type: /[!?]/.test(c.text) ? "confrontation" : "exposition",
      }));
      return { data: classifySchema.parse({ items }), raw: {} };
    }) as unknown as Gateway["generateStructured"],
    embed: async (texts) => {
      calls.embed++;
      return texts.map(fakeVector);
    },
  };
  return { gw, calls };
}

describe.skipIf(!hasTestDb)("style memory", () => {
  let ctx: ReturnType<typeof testClient>;
  let owner: string;
  let wsA: string, wsB: string;
  const store = memoryStorage();
  const fake = fakeGateway();

  async function upload(ws: string, files: string[]) {
    const consent = await createStyleConsent({ userId: owner }, ws, { confirm: true, name: "Asha Verma" }, ctx.db);
    const bytesOf = (f: string) => readFileSync(`tests/fixtures/style/${f}`);
    const ups = await prepareStyleUploads(
      { userId: owner },
      ws,
      { consent_id: consent.id, files: files.map((f) => ({ filename: f, bytes: bytesOf(f).length })) },
      { storage: store, database: ctx.db },
    );
    for (const [i, u] of ups.entries()) {
      const [asset] = await ctx.db.select().from(s.mediaAssets).where(eq(s.mediaAssets.id, u.asset_id));
      await store.put(asset.storage_key, bytesOf(files[i]), u.mime);
    }
    const ids = await queueStyleAssets(ws, ups.map((u) => u.asset_id), ctx.db);
    const progress: number[] = [];
    const result = await ingestStyleAssets(
      { workspaceId: ws, userId: owner, assetIds: ids },
      { storage: store, gateway: fake.gw, database: ctx.db, onProgress: (p) => void progress.push(p) },
    );
    return { consent, ids, result, progress };
  }

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    owner = await createAuthUser(ctx.client, "style@test.local");
    const [a] = await ctx.db.insert(s.workspaces).values({ name: "A", slug: "style-a" }).returning();
    const [b] = await ctx.db.insert(s.workspaces).values({ name: "B", slug: "style-b" }).returning();
    wsA = a.id;
    wsB = b.id;
  });
  afterAll(async () => ctx?.client.end());

  it("refuses uploads without a consent record", async () => {
    const err = await prepareStyleUploads(
      { userId: owner },
      wsA,
      { consent_id: "00000000-0000-4000-8000-000000000000", files: [{ filename: "a.txt", bytes: 10 }] },
      { storage: store, database: ctx.db },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    const bad = await prepareStyleUploads({ userId: owner }, wsA, { consent_id: "00000000-0000-4000-8000-000000000000", files: [{ filename: "a.exe", bytes: 10 }] }, { storage: store, database: ctx.db }).catch((e) => e);
    expect(bad.name).toBe("ZodError");
  });

  it("ingests two Hindi and one Hinglish script into classified, embedded samples", async () => {
    const { result, progress, consent } = await upload(wsA, ["haveli_hindi.txt", "rani.fountain", "bazaar_hinglish.txt"]);
    expect(result.files.every((f) => !f.error && f.samples > 0)).toBe(true);
    expect(progress.at(-1)).toBe(100);
    const rows = await ctx.db.select().from(s.styleSamples).where(eq(s.styleSamples.workspace_id, wsA));
    expect(rows.length).toBe(result.files.reduce((a, f) => a + f.samples, 0));
    expect(rows.every((r) => r.consent_record_id === consent.id && r.embedding?.length === 1536)).toBe(true);
    expect(new Set(rows.map((r) => r.language))).toEqual(new Set(["hi", "hinglish"]));
    const lib = await listStyleLibrary(wsA, ctx.db);
    expect(lib.files.every((f) => f.status === "ready")).toBe(true);
    expect(lib.byLanguage.hi).toBeGreaterThan(0);
  });

  it("retrieves only same-workspace, same-language samples", async () => {
    // Workspace B gets the very same Hindi script.
    await upload(wsB, ["haveli_hindi.txt"]);
    const query = "मीरा: औक़ात? इस चिट्ठी में आपके दस्तख़त हैं।";
    const a = await retrieveStyleExamples({ workspaceId: wsA, language: "hi", queryVector: fakeVector(query), sceneTypes: ["confrontation"] }, { database: ctx.db });
    expect(a.length).toBe(4);
    expect(a[0].text).toContain("औक़ात");
    const idsA = new Set((await ctx.db.select({ id: s.styleSamples.id }).from(s.styleSamples).where(eq(s.styleSamples.workspace_id, wsA))).map((r) => r.id));
    expect(a.every((x) => idsA.has(x.id))).toBe(true);
    expect(a.every((x) => x.language === "hi")).toBe(true);

    const hinglish = await retrieveStyleExamples({ workspaceId: wsA, language: "hinglish", queryVector: fakeVector("Raju locket") }, { database: ctx.db });
    expect(hinglish.every((x) => x.language === "hinglish")).toBe(true);
    const none = await retrieveStyleExamples({ workspaceId: wsA, language: "ta", queryVector: fakeVector(query) }, { database: ctx.db });
    expect(none).toEqual([]);
  });

  it("deleting a file deletes its samples and object", async () => {
    const lib = await listStyleLibrary(wsA, ctx.db);
    const f = lib.files.find((x) => x.filename === "rani.fountain")!;
    const [asset] = await ctx.db.select().from(s.mediaAssets).where(eq(s.mediaAssets.id, f.id));
    await deleteStyleFile({ userId: owner }, wsA, f.id, { storage: store, database: ctx.db });
    expect(await ctx.db.select().from(s.styleSamples).where(eq(s.styleSamples.asset_id, f.id))).toEqual([]);
    expect(store.objects.has(asset.storage_key)).toBe(false);
    const err = await deleteStyleFile({ userId: owner }, wsB, lib.files[0].id, { storage: store, database: ctx.db }).catch((e) => e);
    expect(err.code).toBe("NOT_FOUND");
  });

  it("revoking consent hides samples at once and the purge job deletes them", async () => {
    const lib = await listStyleLibrary(wsA, ctx.db);
    const consentId = lib.consents[0].id;
    await revokeStyleConsent({ userId: owner }, wsA, consentId, ctx.db);
    const hidden = await retrieveStyleExamples({ workspaceId: wsA, language: "hi", queryVector: fakeVector("मीरा") }, { database: ctx.db });
    expect(hidden).toEqual([]);
    const out = await purgeRevokedConsent({ workspaceId: wsA, consentId, userId: owner }, { storage: store, database: ctx.db });
    expect(out.samples).toBeGreaterThan(0);
    const left = await ctx.db.select().from(s.styleSamples).where(eq(s.styleSamples.consent_record_id, consentId));
    expect(left).toEqual([]);
    const audit = await ctx.db.select().from(s.auditLog).where(and(eq(s.auditLog.workspace_id, wsA), eq(s.auditLog.action, "consent.revoked")));
    expect(audit).toHaveLength(1);
    // Workspace B is untouched.
    const b = await ctx.db.select().from(s.styleSamples).where(eq(s.styleSamples.workspace_id, wsB));
    expect(b.length).toBeGreaterThan(0);
  });
});
