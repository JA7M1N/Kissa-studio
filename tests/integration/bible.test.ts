/** Series + bible chain against real Postgres with a mocked LLM provider. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import * as s from "@/db/schema";
import { createSeries } from "@/lib/server/series";
import { getBible, patchBible, runBibleChain } from "@/lib/server/bible";
import { createGateway } from "@/lib/server/llm/gateway";
import { dbUsageStore } from "@/lib/server/llm/store";
import { parsePricing } from "@/lib/server/llm/pricing";
import { structuredVia } from "@/lib/server/llm/providers/base";
import type { GenerateResult, LLMProvider, ProviderRequest } from "@/lib/server/llm/types";
import { AppError } from "@/lib/app-error";
import type { BibleSections } from "@/lib/schemas/bible";
import fixture from "../fixtures/bible/hinglish.json";
import { createAuthUser, hasTestDb, resetTestDb, testClient } from "../helpers/db";

type Fx = Record<string, unknown>;

/** A provider that answers each bible step from a fixture, keyed by feature. */
function fixtureProvider(answers: () => Fx) {
  const calls: ProviderRequest[] = [];
  async function generate(req: ProviderRequest): Promise<GenerateResult> {
    calls.push(req);
    const step = req.feature.replace("bible.", "");
    return {
      text: JSON.stringify(answers()[step]),
      inputTokens: 1200,
      outputTokens: 800,
      provider: "anthropic",
      model: req.model,
      latencyMs: 3,
    };
  }
  const provider: LLMProvider = {
    id: "anthropic",
    generate,
    generateStructured: (req, schema) => structuredVia(generate, req, schema),
  };
  return { provider, calls };
}

describe.skipIf(!hasTestDb)("series bible builder", () => {
  let ctx: ReturnType<typeof testClient>;
  let owner: string;
  let ws: typeof s.workspaces.$inferSelect;
  let answers: Fx;
  let fake: ReturnType<typeof fixtureProvider>;
  let gw: ReturnType<typeof createGateway>;
  const pricing = () =>
    parsePricing({ models: [{ provider: "anthropic", model: "claude-opus-5-5", input_per_million_usd: 5, output_per_million_usd: 25 }] }, 88);

  const newSeries = () =>
    createSeries(
      { userId: owner },
      ws,
      {
        concept: "Ek gareeb delivery boy ko pata chalta hai ki woh ek shaahi parivaar ka waaris hai",
        genre: "underdog_rise",
        tropes: ["underdog_rise", "secret_identity"],
        language: "hinglish",
        script_system: "Latn",
      },
      ctx.db,
    );
  const job = (seriesId: string, extra: object = {}) => ({ workspaceId: ws.id, seriesId, userId: owner, ...extra });

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    owner = await createAuthUser(ctx.client, "head@test.local");
    [ws] = await ctx.db.insert(s.workspaces).values({ name: "Kahani", slug: "kahani", settings: {} }).returning();
    await ctx.db.insert(s.members).values({ workspace_id: ws.id, user_id: owner, role: "owner" });
  });
  beforeEach(() => {
    answers = structuredClone(fixture) as Fx;
    fake = fixtureProvider(() => answers);
    gw = createGateway({ providers: { anthropic: fake.provider }, store: dbUsageStore(ctx.db), pricing });
  });
  afterAll(async () => ctx?.client.end());

  it("creates a series with an empty bible and refuses regional languages without the flag", async () => {
    const row = await newSeries();
    expect(row.script_system).toBe("Latn");
    expect((await getBible(row.id, ctx.db)).sections).toEqual({});
    const err = await createSeries({ userId: owner }, ws, { concept: "Oru kudumbam kathai", genre: "family_bonds", language: "ta" }, ctx.db).catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect(err.code).toBe("FORBIDDEN");
  });

  it("generates the full chain, logs one llm_calls row per step and mirrors characters + glossary", async () => {
    const row = await newSeries();
    const result = await runBibleChain(job(row.id), { gateway: gw, database: ctx.db });
    expect(result.steps).toEqual(["premise", "characters", "world_arc", "twists", "glossary", "consistency"]);
    expect(fake.calls.map((c) => c.feature)).toEqual(result.steps.map((x) => `bible.${x}`));
    // later steps see earlier sections as context
    expect(fake.calls[2].messages[0].content).toContain("Arjun Yadav");

    const calls = await ctx.db.select().from(s.llmCalls).where(eq(s.llmCalls.workspace_id, ws.id));
    expect(calls.filter((c) => c.prompt_id?.startsWith("bible.")).length).toBeGreaterThanOrEqual(6);
    expect(new Set(calls.map((c) => c.feature))).toEqual(
      new Set(["bible.premise", "bible.characters", "bible.world_arc", "bible.twists", "bible.glossary", "bible.consistency"]),
    );

    const chars = await ctx.db.select().from(s.characters).where(eq(s.characters.series_id, row.id)).orderBy(asc(s.characters.sort));
    expect(chars.map((c) => [c.name_native, c.name_roman])[0]).toEqual(["अर्जुन यादव", "Arjun Yadav"]);
    expect(chars).toHaveLength(5);
    const terms = await ctx.db.select().from(s.glossaryTerms).where(eq(s.glossaryTerms.series_id, row.id));
    expect(terms.find((t) => t.term_roman === "Rajgarh")?.do_not_translate).toBe(true);

    const [updated] = await ctx.db.select().from(s.series).where(eq(s.series.id, row.id));
    expect(updated.logline).toContain("delivery boy");
    const audit = await ctx.db.select().from(s.auditLog).where(eq(s.auditLog.action, "bible.generated"));
    expect(audit.length).toBeGreaterThan(0);
  });

  it("never overwrites a locked section on regenerate", async () => {
    const row = await newSeries();
    await runBibleChain(job(row.id), { gateway: gw, database: ctx.db });
    const before = await getBible(row.id, ctx.db);
    await patchBible({ userId: owner }, ws.id, row.id, { sections: {}, locked_sections: ["characters"] }, ctx.db);

    // The model now returns different characters and a different world.
    const changed = structuredClone(fixture.characters.characters);
    changed[0].age = 31;
    answers.characters = { characters: changed };
    answers.world_arc = { ...fixture.world_arc, finale: "Naya finale" };
    fake.calls.length = 0;

    const r1 = await runBibleChain(job(row.id, { sections: ["world_arc"] }), { gateway: gw, database: ctx.db });
    expect(r1.steps).toEqual(["world_arc", "consistency"]);
    const r2 = await runBibleChain(job(row.id, { sections: ["characters"] }), { gateway: gw, database: ctx.db });
    expect(r2.steps).toEqual(["consistency"]);
    expect(fake.calls.map((c) => c.feature)).not.toContain("bible.characters");

    const after = await getBible(row.id, ctx.db);
    const secs = after.sections as BibleSections;
    expect(secs.characters).toEqual((before.sections as BibleSections).characters);
    expect(secs.world_arc?.finale).toBe("Naya finale");
    const [arjun] = await ctx.db.select().from(s.characters).where(eq(s.characters.name_roman, "Arjun Yadav"));
    expect(arjun.age).toBe(24);
  });

  it("does not write a section that gets locked while the job is running", async () => {
    const row = await newSeries();
    await runBibleChain(job(row.id), { gateway: gw, database: ctx.db });
    answers.twists = { twists: [{ id: "T9", description: "Naya twist", reveal_episode_hint: 6, setup_needed: "Kuch" }] };
    const r = await runBibleChain(job(row.id, { sections: ["twists"] }), {
      gateway: gw,
      database: ctx.db,
      onStep: async (step) => {
        if (step === "twists") {
          await patchBible({ userId: owner }, ws.id, row.id, { sections: {}, locked_sections: ["twists"] }, ctx.db);
        }
      },
    });
    expect(r.skipped).toEqual(["twists"]);
    const secs = (await getBible(row.id, ctx.db)).sections as BibleSections;
    expect(secs.twists?.[0].id).toBe("T1");
  });

  it("stores consistency issues (e.g. an injected age contradiction)", async () => {
    const row = await newSeries();
    answers.consistency = {
      issues: [
        {
          section: "characters",
          description: "Arjun is 24 in Characters but the premise says he was lost 30 years ago.",
          fix_suggestion: "Change the premise to 24 years ago.",
          severity: "high",
        },
      ],
    };
    const r = await runBibleChain(job(row.id), { gateway: gw, database: ctx.db });
    expect(r.issues).toBe(1);
    const secs = (await getBible(row.id, ctx.db)).sections as BibleSections;
    expect(secs.consistency?.issues[0].severity).toBe("high");
    // the consistency prompt received the whole bible
    expect(fake.calls.at(-1)!.messages[0].content).toContain("Arjun Yadav");
  });

  it("PATCH bumps the version, refuses edits to locked sections and stale versions", async () => {
    const row = await newSeries();
    await runBibleChain(job(row.id), { gateway: gw, database: ctx.db });
    const b0 = await getBible(row.id, ctx.db);
    const premise = { ...(b0.sections as BibleSections).premise!, tone: "Darker, slower burn" };
    const b1 = await patchBible({ userId: owner }, ws.id, row.id, { sections: { premise }, version: b0.version }, ctx.db);
    expect(b1.version).toBe(b0.version + 1);
    expect((b1.sections as BibleSections).premise?.tone).toBe("Darker, slower burn");

    const stale = await patchBible({ userId: owner }, ws.id, row.id, { sections: { premise }, version: b0.version }, ctx.db).catch((e) => e);
    expect(stale.code).toBe("CONFLICT");

    await patchBible({ userId: owner }, ws.id, row.id, { sections: {}, locked_sections: ["premise"] }, ctx.db);
    const locked = await patchBible({ userId: owner }, ws.id, row.id, { sections: { premise } }, ctx.db).catch((e) => e);
    expect(locked.code).toBe("CONFLICT");

    // Removing a character from the bible removes its row.
    await patchBible({ userId: owner }, ws.id, row.id, { sections: { characters: fixture.characters.characters.slice(0, 4) } }, ctx.db);
    const chars = await ctx.db.select().from(s.characters).where(eq(s.characters.series_id, row.id));
    expect(chars.map((c) => c.name_roman)).not.toContain("Meera Rathore");
  });

  it("hides series from other workspaces", async () => {
    const row = await newSeries();
    const [other] = await ctx.db.insert(s.workspaces).values({ name: "Other", slug: "other", settings: {} }).returning();
    const err = await runBibleChain({ workspaceId: other.id, seriesId: row.id, userId: owner }, { gateway: gw, database: ctx.db }).catch((e) => e);
    expect(err.code).toBe("NOT_FOUND");
  });
});
