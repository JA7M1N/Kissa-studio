/** Compliance: finalize (consent pre-check, label, metadata, manifest), takedowns, 410, package, audit. */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as s from "@/db/schema";
import { makeDeclaration } from "@/lib/compliance";
import { createSeries } from "@/lib/server/series";
import { memoryStorage } from "@/lib/server/storage";
import {
  actionTakedown,
  assetDownloadUrl,
  auditCsv,
  escalateTakedowns,
  listAudit,
  startDeliveryPackage,
  submitTakedown,
} from "@/lib/server/compliance";
import { startDubbing } from "@/lib/server/dub";
import type { Actor } from "@/lib/server/editor";
import { probe } from "@/worker/lib/ffmpeg";
import { finalizeMedia, recordManifest } from "@/worker/lib/finalize";
import { buildDeliveryPackage } from "@/worker/package/run";
import { createAuthUser, hasTestDb, resetTestDb, testClient } from "../helpers/db";

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasTestDb || !hasFfmpeg)("compliance", () => {
  let ctx: ReturnType<typeof testClient>;
  let wsId: string, seriesId: string, epId: string, locId: string, userId: string;
  let actor: Actor;
  let libraryVoice: string, clonedVoice: string, consentId: string;
  const store = memoryStorage();
  const tmp = mkdtempSync(path.join(tmpdir(), "comptest-"));
  const ff = (args: string[]) => execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...args]);
  const px = (file: string, x: number, y: number) =>
    execFileSync("ffmpeg", [
      "-loglevel",
      "error",
      "-ss",
      "1",
      "-i",
      file,
      "-frames:v",
      "1",
      "-vf",
      `crop=2:2:${x}:${y}`,
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "-",
    ]);

  beforeAll(async () => {
    await resetTestDb();
    ctx = testClient();
    userId = await createAuthUser(ctx.client, "comp@test.local");
    const [ws] = await ctx.db
      .insert(s.workspaces)
      .values({ name: "Kissa Films", slug: "comp-ws", settings: {} })
      .returning();
    wsId = ws.id;
    await ctx.db.insert(s.members).values({ workspace_id: wsId, user_id: userId, role: "owner" });
    actor = { workspaceId: wsId, userId, role: "owner" };
    seriesId = (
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
      .values({ series_id: seriesId, target_language: "ta", status: "qa" })
      .returning();
    locId = loc.id;
    const [c] = await ctx.db
      .insert(s.consentRecords)
      .values({
        workspace_id: wsId,
        type: "voice",
        subject_name: "Asha",
        scope: { uses: ["clone_voice"], languages: ["ta"] },
        signed_at: new Date(),
      })
      .returning();
    consentId = c.id;
    const [lib, clone] = await ctx.db
      .insert(s.voices)
      .values([
        { provider: "sarvam", provider_voice_id: "priya", display_name: "Priya", language: "ta" },
        {
          workspace_id: wsId,
          provider: "sarvam",
          provider_voice_id: "svc-1",
          display_name: "Asha clone",
          language: "ta",
          is_cloned: true,
          consent_record_id: consentId,
        },
      ])
      .returning();
    libraryVoice = lib.id;
    clonedVoice = clone.id;
    ff([
      "-f",
      "lavfi",
      "-i",
      "color=c=black:s=360x640:d=2:r=25",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=220:duration=2:sample_rate=48000",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      path.join(tmp, "src.mp4"),
    ]);
    ff([
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=220:duration=2:sample_rate=48000",
      path.join(tmp, "src.wav"),
    ]);
  });
  afterAll(async () => ctx?.client.end());

  const input = (file: string, kind: "video" | "audio" | "srt", voiceIds: string[]) => ({
    file,
    kind,
    workspaceId: wsId,
    seriesId,
    language: "ta",
    voiceIds,
    components: ["dub" as const],
    models: ["tts:sarvam"],
    declaration: makeDeclaration(userId),
  });

  let videoAssetId: string;
  it("finalize labels the video, embeds kissa_* metadata, verifies it and records a manifest", async () => {
    const file = path.join(tmp, "a.mp4");
    copyFileSync(path.join(tmp, "src.mp4"), file);
    const fin = await finalizeMedia(input(file, "video", [libraryVoice, clonedVoice]), {
      database: ctx.db,
    });
    const tags = (await probe(file)).tags!;
    for (const k of [
      "kissa_ai_generated",
      "kissa_ai_components",
      "kissa_manifest_id",
      "kissa_workspace",
      "kissa_created_at",
      "kissa_models",
      "kissa_consent_ids",
    ])
      expect(tags).toHaveProperty(k);
    expect(tags.kissa_manifest_id).toBe(fin.manifestId);
    expect(tags.kissa_consent_ids).toBe(consentId);
    expect(JSON.parse(tags.comment).kissa_ai_generated).toBe(true);
    // the label box darkens/lightens the top-left safe area; the bottom-right stays black
    const label = [...px(file, 40, 60)];
    expect(Math.max(...label)).toBeGreaterThan(30);
    expect(Math.max(...px(file, 340, 620))).toBeLessThan(20);
    expect(fin).toMatchObject({
      labelApplied: true,
      metadataEmbedded: true,
      consentIds: [consentId],
    });
    const [a] = await ctx.db
      .insert(s.mediaAssets)
      .values({
        workspace_id: wsId,
        series_id: seriesId,
        episode_id: epId,
        kind: "video",
        storage_key: `ws/${wsId}/dubs/x/a.mp4`,
        mime: "video/mp4",
        bytes: 1,
        language: "ta",
        metadata: { role: "video", filename: "episode_1_ta.mp4" },
      })
      .returning();
    videoAssetId = a.id;
    const { readFileSync } = await import("node:fs");
    await store.put(a.storage_key, readFileSync(file), "video/mp4");
    await recordManifest(ctx.db, a.id, fin);
    const [m] = await ctx.db
      .select()
      .from(s.complianceManifests)
      .where(eq(s.complianceManifests.asset_id, a.id));
    expect(m).toMatchObject({
      id: fin.manifestId,
      label_applied: true,
      metadata_embedded: true,
      consent_ids: [consentId],
      sha256: fin.sha256,
    });
    expect(m.user_declaration).toMatchObject({ user_id: userId });
  });

  it("finalize embeds WAV comment metadata and writes an SRT sidecar", async () => {
    const wav = path.join(tmp, "a.wav");
    copyFileSync(path.join(tmp, "src.wav"), wav);
    const fin = await finalizeMedia(input(wav, "audio", [libraryVoice]), { database: ctx.db });
    expect(JSON.parse((await probe(wav)).tags!.comment).kissa_manifest_id).toBe(fin.manifestId);
    const srt = path.join(tmp, "a.srt");
    (await import("node:fs")).writeFileSync(srt, "1\n00:00:00,000 --> 00:00:01,000\nவணக்கம்\n");
    const s2 = await finalizeMedia(input(srt, "srt", [libraryVoice]), { database: ctx.db });
    expect(JSON.parse(s2.sidecar!.toString()).kissa_ai_generated).toBe(true);
  });

  it("blocks a cloned voice whose consent was revoked, or that is out of scope", async () => {
    const file = path.join(tmp, "b.mp4");
    copyFileSync(path.join(tmp, "src.mp4"), file);
    await expect(
      finalizeMedia(
        { ...input(file, "video", [clonedVoice]), language: "te" },
        { database: ctx.db },
      ),
    ).rejects.toMatchObject({ code: "CONSENT_MISSING" });
    await ctx.db
      .update(s.consentRecords)
      .set({ revoked_at: new Date() })
      .where(eq(s.consentRecords.id, consentId));
    await expect(
      finalizeMedia(input(file, "video", [clonedVoice]), { database: ctx.db }),
    ).rejects.toMatchObject({ code: "CONSENT_MISSING", message: expect.stringMatching(/revoked/) });
    // library voices are fine
    await expect(
      finalizeMedia(input(file, "audio", [libraryVoice]), {
        database: ctx.db,
        ffmpeg: async () => undefined,
        probe: async () => ({ duration_ms: 0, streams: [], tags: {} }),
      }),
    ).rejects.toThrow(/metadata check failed/);
  });

  it("refuses to start dubbing without the declaration", async () => {
    await expect(
      startDubbing(actor, locId, {}, { database: ctx.db, enqueueFn: async () => "j" }),
    ).rejects.toMatchObject({ code: "DECLARATION_REQUIRED", httpStatus: 422 });
    await expect(
      startDeliveryPackage(actor, locId, {}, { database: ctx.db, enqueueFn: async () => "j" }),
    ).rejects.toMatchObject({ code: "DECLARATION_REQUIRED" });
  });

  it("delivery package: labelled media, provenance JSONs, manifest.json, consent summary without contacts", async () => {
    const [dub] = await ctx.db
      .insert(s.dubJobs)
      .values({ workspace_id: wsId, episode_id: epId, localization_id: locId, status: "done" })
      .returning();
    await ctx.db
      .update(s.mediaAssets)
      .set({ metadata: { role: "video", filename: "episode_1_ta.mp4", dub_job_id: dub.id } })
      .where(eq(s.mediaAssets.id, videoAssetId));
    // an unlabelled mix from before Prompt 16 is left out
    await ctx.db
      .insert(s.mediaAssets)
      .values({
        workspace_id: wsId,
        series_id: seriesId,
        episode_id: epId,
        kind: "mix",
        storage_key: "k/old.wav",
        mime: "audio/wav",
        bytes: 1,
        language: "ta",
        metadata: { role: "mix", dub_job_id: dub.id, filename: "ep001_mix_ta.wav" },
      });
    const html: string[] = [];
    const out = await buildDeliveryPackage(
      { workspaceId: wsId, userId, localizationId: locId, declaration: makeDeclaration(userId) },
      {
        database: ctx.db,
        storage: store,
        pdf: async (h) => (html.push(h), Buffer.from("%PDF-1.7")),
      },
    );
    expect(out.files).toBe(1);
    expect(out.skipped).toEqual([expect.objectContaining({ file: "ep001_mix_ta.wav" })]);
    const [pkg] = await ctx.db
      .select()
      .from(s.mediaAssets)
      .where(eq(s.mediaAssets.id, out.asset_id));
    const zip = await JSZip.loadAsync(await store.get(pkg.storage_key));
    expect(Object.keys(zip.files).sort()).toEqual([
      "consent_summary.pdf",
      "manifest.json",
      "video/",
      "video/ep001_ta.mp4",
      "video/ep001_ta.mp4.provenance.json",
    ]);
    const manifest = JSON.parse(await zip.file("manifest.json")!.async("string"));
    expect(manifest).toMatchObject({
      language: "ta",
      ai_generated: true,
      consent_record_ids: [consentId],
      declaration: { user_id: userId },
    });
    expect(html[0]).toContain("Asha");
    expect(html[0]).toContain("REVOKED");
  });

  it("takedown: 2-hour SLA, alert at once, escalation, one-click disable, 410 on download", async () => {
    const alert = vi.fn(async () => 1);
    const now = new Date("2026-12-23T10:00:00Z");
    const t = await submitTakedown(
      {
        reason: "non_consensual_deepfake",
        name: "Asha",
        email: "Asha@Example.com",
        asset_ref: `https://kissa.studio/w/comp-ws/assets/${videoAssetId}/download`,
        declaration: true,
      },
      { ip: "1.2.3.4", now },
      { database: ctx.db, alert },
    );
    expect(t.sla_due_at.toISOString()).toBe("2026-12-23T12:00:00.000Z");
    expect(alert).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "takedown.new", minutes_left: 120 }),
    );
    const [row] = await ctx.db
      .select()
      .from(s.takedownRequests)
      .where(eq(s.takedownRequests.id, t.id));
    expect(row).toMatchObject({
      asset_id: videoAssetId,
      workspace_id: wsId,
      complainant_email: "asha@example.com",
    });
    expect(row.alerted_at).not.toBeNull();

    alert.mockClear();
    expect(
      await escalateTakedowns({ database: ctx.db, alert, now: new Date("2026-12-23T11:00:00Z") }),
    ).toEqual({ escalated: 0 });
    expect(
      await escalateTakedowns({ database: ctx.db, alert, now: new Date("2026-12-23T11:35:00Z") }),
    ).toEqual({ escalated: 1 });
    expect(
      await escalateTakedowns({ database: ctx.db, alert, now: new Date("2026-12-23T11:40:00Z") }),
    ).toEqual({ escalated: 0 });
    expect(
      await escalateTakedowns({ database: ctx.db, alert, now: new Date("2026-12-23T11:50:00Z") }),
    ).toEqual({ escalated: 1 });
    expect(alert).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "takedown.escalation", minutes_left: 10 }),
    );

    const before = await assetDownloadUrl(wsId, videoAssetId, { database: ctx.db, storage: store });
    const oldKey = before.replace("memory://get/", "");
    await actionTakedown(userId, t.id, { action: "disable" }, { database: ctx.db, storage: store });
    await expect(
      assetDownloadUrl(wsId, videoAssetId, { database: ctx.db, storage: store }),
    ).rejects.toMatchObject({ code: "GONE", httpStatus: 410 });
    await expect(store.get(oldKey)).rejects.toThrow();
    const [after] = await ctx.db
      .select()
      .from(s.takedownRequests)
      .where(eq(s.takedownRequests.id, t.id));
    expect(after).toMatchObject({ status: "actioned", actioned_by: userId });
    expect(
      await escalateTakedowns({ database: ctx.db, alert, now: new Date("2026-12-23T12:30:00Z") }),
    ).toEqual({ escalated: 0 });
  });

  it("audit viewer filters by action and exports CSV safely", async () => {
    const rows = await listAudit(actor, { action: "takedown." }, ctx.db);
    expect(rows.map((r) => r.action).sort()).toEqual(["takedown.actioned", "takedown.received"]);
    await expect(listAudit({ ...actor, role: "writer" }, {}, ctx.db)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const csv = auditCsv([{ ...rows[0], payload: { note: "=HYPERLINK(1)" }, action: "=cmd" }]);
    expect(csv.split("\r\n")[1]).toContain(",'=cmd,");
  });
});
