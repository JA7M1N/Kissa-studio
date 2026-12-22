/** Lip-sync: cut, submit (fake sync.so), webhook idempotency, frame-accurate splice, credits. */
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as s from "@/db/schema";
import { createSeries } from "@/lib/server/series";
import { memoryStorage } from "@/lib/server/storage";
import { handleSyncWebhook, rejectSegment, startLipsync } from "@/lib/server/lipsync";
import type { LipsyncProvider, SyncGeneration } from "@/lib/server/lipsync/sync";
import type { SegmentState } from "@/lib/lipsync/segments";
import type { Actor } from "@/lib/server/editor";
import { probe } from "@/worker/lib/ffmpeg";
import { spliceSegments, submitSegments } from "@/worker/lipsync/run";
import { createAuthUser, hasTestDb, resetTestDb, testClient } from "../helpers/db";

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const SECRET = "whsec_test";
function signed(body: object, delivery: string) {
  const raw = JSON.stringify(body);
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", SECRET).update(`${t}.${raw}`).digest("hex");
  return {
    raw,
    headers: new Headers({ "sync-signature": `t=${t},v1=${v1}`, "sync-delivery-id": delivery }),
  };
}

describe.skipIf(!hasTestDb || !hasFfmpeg)("lip-sync pipeline", () => {
  let ctx: ReturnType<typeof testClient>;
  let wsId: string, epId: string, locId: string;
  let actor: Actor;
  const store = memoryStorage();
  const tmp = mkdtempSync(path.join(tmpdir(), "lstest-"));
  const ff = (args: string[]) => execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...args]);
  let n = 0;
  const submitted: string[] = [];
  const provider: LipsyncProvider = {
    async submit(p) {
      submitted.push(p.idempotencyKey);
      return { id: `gen_${n++}`, status: "PENDING" };
    },
    async get(id) {
      return { id, status: "PROCESSING" };
    },
  };
  // vendor result: a different size and frame rate, slightly too short, so conform must fix it
  const fetchFn = (async () =>
    new Response(readFileSync(path.join(tmp, "result.mp4")))) as unknown as typeof fetch;
  const credits = {
    reserve: vi.fn(async () => ({ ok: true as const, reservation: "r1" })),
    commit: vi.fn(async () => ({ ok: true as const })),
    release: vi.fn(async () => ({ ok: true as const })),
  };
  const deps = () => ({
    provider,
    database: ctx.db,
    storage: store,
    credits,
    enqueueFn: vi.fn(async () => "job"),
    fetchFn,
    usdInr: 88,
  });

  async function seedDub() {
    const [dub] = await ctx.db
      .insert(s.dubJobs)
      .values({ workspace_id: wsId, episode_id: epId, localization_id: locId, status: "done" })
      .returning();
    for (const [role, file, mime, kind] of [
      ["video", "dub.mp4", "video/mp4", "video"],
      ["mix", "mix.wav", "audio/wav", "mix"],
    ] as const) {
      const body = readFileSync(path.join(tmp, file));
      const key = `ws/${wsId}/dub/${dub.id}/${file}`;
      await store.put(key, body, mime);
      await ctx.db
        .insert(s.mediaAssets)
        .values({
          workspace_id: wsId,
          episode_id: epId,
          kind,
          storage_key: key,
          mime,
          bytes: body.length,
          duration_ms: 6000,
          language: "ta",
          metadata: { role, dub_job_id: dub.id, ai_generated: true, fps: 25 },
        });
    }
  }

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    const userId = await createAuthUser(ctx.client, "ls@test.local");
    const [ws] = await ctx.db
      .insert(s.workspaces)
      .values({ name: "Kissa Films", slug: "ls-ws", settings: { flags: { lipsync_beta: true } } })
      .returning();
    wsId = ws.id;
    await ctx.db.insert(s.members).values({ workspace_id: wsId, user_id: userId, role: "owner" });
    actor = { workspaceId: wsId, userId, role: "owner" };
    const seriesId = (
      await createSeries(
        { userId },
        ws,
        { concept: "Haveli secrets and revenge", genre: "revenge", language: "hi" },
        ctx.db,
      )
    ).id;
    const [ep] = await ctx.db
      .insert(s.episodes)
      .values({ series_id: seriesId, number: 1, status: "approved" })
      .returning();
    epId = ep.id;
    const [loc] = await ctx.db
      .insert(s.localizations)
      .values({ series_id: seriesId, target_language: "ta", status: "reviewing" })
      .returning();
    locId = loc.id;
    ff([
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=180x320:d=6:r=25",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=220:duration=6:sample_rate=48000",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      path.join(tmp, "dub.mp4"),
    ]);
    ff([
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=220:duration=6:sample_rate=48000",
      path.join(tmp, "mix.wav"),
    ]);
    ff([
      "-f",
      "lavfi",
      "-i",
      "color=c=red:s=360x640:d=1.7:r=30",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      path.join(tmp, "result.mp4"),
    ]);
    await seedDub();
  });
  afterAll(async () => ctx?.client.end());

  it("refuses without the beta flag", async () => {
    await ctx.db.update(s.workspaces).set({ settings: {} }).where(eq(s.workspaces.id, wsId));
    await expect(
      startLipsync(
        actor,
        locId,
        epId,
        { segments: [{ start_ms: 1000, end_ms: 3000 }], declaration: true },
        { database: ctx.db, enqueueFn: async () => "j", syncConfigured: true, usdInr: 88 },
      ),
    ).rejects.toThrow(/not enabled/);
    await ctx.db
      .update(s.workspaces)
      .set({ settings: { flags: { lipsync_beta: true } } })
      .where(eq(s.workspaces.id, wsId));
  });

  let jobId: string;
  it("starts with an estimate, cuts segments and submits them with idempotency keys", async () => {
    const r = await startLipsync(
      actor,
      locId,
      epId,
      {
        segments: [
          { start_ms: 3000, end_ms: 5000 },
          { start_ms: 1000, end_ms: 2000 },
        ],
        declaration: true,
      },
      { database: ctx.db, enqueueFn: async () => "j", syncConfigured: true, usdInr: 88 },
    );
    expect(r.estimate).toMatchObject({
      seconds: 3,
      frames: 75,
      vendor_paise: Math.ceil(75 * 0.00333 * 88 * 100),
    });
    jobId = r.id;
    await submitSegments({ lipsyncJobId: jobId, userId: actor.userId }, deps());
    const [row] = await ctx.db.select().from(s.lipsyncJobs).where(eq(s.lipsyncJobs.id, jobId));
    expect(row.status).toBe("processing");
    const segs = row.segments as SegmentState[];
    expect(segs.map((x) => [x.start_ms, x.status, x.provider_job_id, x.frames])).toEqual([
      [1000, "submitted", "gen_0", 25],
      [3000, "submitted", "gen_1", 50],
    ]);
    expect(submitted).toEqual([`${jobId}-0`, `${jobId}-1`]);
    const cut = await probe(path.join(tmp, "dub.mp4"));
    expect(cut.duration_ms).toBeGreaterThan(5900);
    expect((await store.get(`ws/${wsId}/lipsync/${jobId}/seg-1.mp4`)).length).toBeGreaterThan(0);
  });

  it("webhook: signed, idempotent, enqueues the splice once all segments finish", async () => {
    const enqueueFn = vi.fn(async () => "j");
    const w = (gen: SyncGeneration, delivery: string) => {
      const { raw, headers } = signed(gen, delivery);
      return handleSyncWebhook(raw, headers, {
        database: ctx.db,
        enqueueFn,
        secret: SECRET,
        production: true,
      });
    };
    await expect(
      handleSyncWebhook("{}", new Headers({ "sync-signature": "t=1,v1=00" }), {
        database: ctx.db,
        enqueueFn,
        secret: SECRET,
        production: true,
      }),
    ).rejects.toThrow(/signature/);
    await expect(
      handleSyncWebhook("{}", new Headers(), {
        database: ctx.db,
        enqueueFn,
        secret: null,
        production: true,
      }),
    ).rejects.toThrow(/not configured/);
    expect(
      await w({ id: "gen_0", status: "COMPLETED", outputUrl: "https://cdn/0.mp4" }, "d1"),
    ).toMatchObject({ ok: true, changed: true });
    expect(enqueueFn).not.toHaveBeenCalled();
    expect(
      await w({ id: "gen_0", status: "COMPLETED", outputUrl: "https://cdn/0.mp4" }, "d1"),
    ).toEqual({ duplicate: true });
    // a late FAILED for a segment that already completed changes nothing
    expect(await w({ id: "gen_0", status: "FAILED", error: "late" }, "d2")).toMatchObject({
      ok: true,
      changed: false,
    });
    expect(
      await w({ id: "gen_1", status: "COMPLETED", outputUrl: "https://cdn/1.mp4" }, "d3"),
    ).toMatchObject({ changed: true });
    expect(enqueueFn).toHaveBeenCalledTimes(1);
    expect(enqueueFn.mock.calls[0]).toEqual([
      "lipsync.splice",
      { lipsyncJobId: jobId },
      expect.objectContaining({ dedupeKey: `lipsync-splice:${jobId}:` }),
    ]);
    expect(await w({ id: "gen_unknown", status: "COMPLETED" }, "d4")).toEqual({ ignored: true });
    const [row] = await ctx.db.select().from(s.lipsyncJobs).where(eq(s.lipsyncJobs.id, jobId));
    expect((row.segments as SegmentState[]).map((x) => x.status)).toEqual([
      "completed",
      "completed",
    ]);
  });

  it("splices results frame-accurately: same frame count and duration, labelled output", async () => {
    const out = await spliceSegments({ lipsyncJobId: jobId }, deps());
    expect(out).toMatchObject({ status: "done", spliced: 2 });
    const [asset] = await ctx.db
      .select()
      .from(s.mediaAssets)
      .where(eq(s.mediaAssets.id, out.output_asset_id!));
    expect(asset.metadata).toMatchObject({
      role: "lipsync_video",
      ai_components: { dub: true, lipsync: true },
    });
    const file = path.join(tmp, "out.mp4");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(file, await store.get(asset.storage_key));
    const p = await probe(file);
    const v = p.streams.find((x) => x.type === "video")!;
    expect(v.width).toBe(180);
    expect(v.fps).toBe(25);
    expect(Math.abs((v.frames ?? 0) - 150)).toBeLessThanOrEqual(1);
    expect(Math.abs(p.duration_ms - 6000)).toBeLessThanOrEqual(40 + 25);
    expect(p.streams.some((x) => x.type === "audio")).toBe(true);
    // frame 37 (inside 1–2 s) is red from the vendor; frame 60 (2.4 s) is the original
    const px = (t: number) =>
      execFileSync("ffmpeg", [
        "-loglevel",
        "error",
        "-ss",
        String(t),
        "-i",
        file,
        "-frames:v",
        "1",
        "-vf",
        "scale=1:1",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-",
      ]);
    const red = px(1.5);
    expect(red[0]).toBeGreaterThan(200);
    expect(red[1]).toBeLessThan(60);
    expect(credits.commit).toHaveBeenCalledWith("r1", 3000, expect.anything());
    expect(out.cost_paise).toBe(Math.ceil(75 * 0.00333 * 88 * 100));
  });

  it("rejecting a segment re-splices with the original there", async () => {
    const enqueueFn = vi.fn(async () => "j");
    expect(await rejectSegment(actor, jobId, 1, { database: ctx.db, enqueueFn })).toEqual({
      rejected: [1],
    });
    expect((enqueueFn.mock.calls[0] as unknown[])[2]).toMatchObject({ dedupeKey: `lipsync-splice:${jobId}:1` });
    const out = await spliceSegments({ lipsyncJobId: jobId }, deps());
    expect(out.spliced).toBe(1);
  });

  it("releases the credit reservation when submission fails", async () => {
    credits.release.mockClear();
    const broken = {
      ...deps(),
      provider: { ...provider, submit: async () => Promise.reject(new Error("sync.so 500")) },
    };
    const r = await startLipsync(
      actor,
      locId,
      epId,
      { segments: [{ start_ms: 1000, end_ms: 2500 }], declaration: true },
      { database: ctx.db, enqueueFn: async () => "j", syncConfigured: true, usdInr: 88 },
    );
    await expect(
      submitSegments({ lipsyncJobId: r.id, userId: actor.userId }, broken),
    ).rejects.toThrow(/500/);
    expect(credits.release).toHaveBeenCalledWith("r1", expect.anything());
    const [row] = await ctx.db.select().from(s.lipsyncJobs).where(eq(s.lipsyncJobs.id, r.id));
    expect(row.status).toBe("failed");
  });
});
