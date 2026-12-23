/**
 * Job 'dub.episode': approved translated lines + locked voices -> per-line TTS (cached) ->
 * timing fit (video mode) -> dialogue stem -> mix over M&E (or ducked original) -> MP4 ->
 * SRT from actual placements -> assets, dub_jobs row, credits, speech-rate update.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { characters as charactersTable, dubJobs, episodes, localizations, mediaAssets, scriptVersions, translatedLines, voiceCastings, voices, workspaces } from "@/db/schema";
import { DEFAULT_GAP_MS, DEFAULT_SLACK_MS, MAX_REPHRASES, MAX_TEMPO, fitDecision, rollingRate, slotsFromCues, sequentialStarts, stripTags, ttsCacheKey, type Slot } from "@/lib/dub/fit";
import { parseSrt } from "@/lib/loc/srt";
import type { DubLineLog } from "@/lib/schemas/dub";
import type { Block } from "@/lib/schemas/script";
import { LANGUAGE_LABELS } from "@/lib/series-options";
import { graphemeCount } from "@/lib/text";
import { audit } from "@/lib/server/audit";
import * as credits from "@/lib/server/credits";
import { db as defaultDb, type DB } from "@/lib/server/db";
import type { DubJobData } from "@/lib/server/dub";
import { episodeSources } from "@/lib/server/dub";
import { AppError } from "@/lib/server/errors";
import type { Gateway } from "@/lib/server/llm/gateway";
import { prompts } from "@/lib/server/llm/promptRegistry";
import { episodeSubtitles } from "@/lib/server/localization";
import { getSeries } from "@/lib/server/series";
import { assetKey, storage as defaultStorage, type ObjectStorage } from "@/lib/server/storage";
import { synthesizeLogged, ttsCost, type TtsDeps, type TtsProviderId } from "@/lib/server/tts";
import { wavInfo } from "@/lib/server/tts/wav";
import { finalizeMedia, recordManifest, type Finalized } from "../lib/finalize";
import { atempoArgs, ffmpeg as defaultFfmpeg, mixArgs, muxArgs, normalizeArgs, probe as defaultProbe, stemArgs } from "../lib/ffmpeg";

export interface DubDeps extends TtsDeps {
  gateway: Pick<Gateway, "generateStructured">;
  storage?: ObjectStorage;
  onProgress?: (pct: number) => unknown;
  ffmpeg?: (args: string[], timeoutMs?: number) => Promise<unknown>;
  probe?: typeof defaultProbe;
  /** Compliance finaliser (label, metadata, consent pre-check). Injectable for tests. */
  finalize?: typeof finalizeMedia;
}

const rephraseSchema = z.object({ line: z.string().min(1).max(1000) });

export async function runDub(job: DubJobData, deps: DubDeps) {
  const database = deps.database ?? defaultDb();
  const store = deps.storage ?? defaultStorage();
  const ff = deps.ffmpeg ?? defaultFfmpeg;
  const probe = deps.probe ?? defaultProbe;
  const progress = async (p: number) => deps.onProgress?.(p);

  const [loc] = await database.select().from(localizations).where(eq(localizations.id, job.localizationId));
  if (!loc) throw new AppError("NOT_FOUND", "Localization not found");
  const s = await getSeries(job.workspaceId, loc.series_id, database);
  const lang = loc.target_language;
  const [ep] = await database
    .select({ id: episodes.id, number: episodes.number, content: scriptVersions.content })
    .from(episodes)
    .innerJoin(scriptVersions, eq(scriptVersions.id, episodes.current_version_id))
    .where(and(eq(episodes.id, job.episodeId), eq(episodes.series_id, s.id)));
  if (!ep) throw new AppError("NOT_FOUND", "Episode not found");
  const blocks = ((ep.content as { blocks?: Block[] }).blocks ?? []).filter((b): b is Extract<Block, { type: "dialogue" }> => b.type === "dialogue");
  if (!blocks.length) throw new AppError("CONFLICT", "This episode has no dialogue");

  // Lines and voices must be ready before anything is charged.
  const tl = await database.select().from(translatedLines).where(and(eq(translatedLines.localization_id, loc.id), eq(translatedLines.episode_id, ep.id)));
  const byBlock = new Map(tl.map((l) => [l.block_id, l]));
  const notReady = blocks.filter((b) => byBlock.get(b.id)?.status !== "approved" || !byBlock.get(b.id)?.target_text);
  if (notReady.length) throw new AppError("CONFLICT", `${notReady.length} dialogue line(s) are not approved yet`);
  const chars = await database.select().from(charactersTable).where(eq(charactersTable.series_id, s.id));
  const castRows = await database
    .select({ character_id: voiceCastings.character_id, voice: voices })
    .from(voiceCastings)
    .innerJoin(voices, eq(voices.id, voiceCastings.voice_id))
    .where(and(eq(voiceCastings.series_id, s.id), eq(voiceCastings.language, lang)));
  const voiceFor = (b: Extract<Block, { type: "dialogue" }>) => {
    const c = chars.find((x) => x.id === b.character_id) ?? chars.find((x) => x.name_roman === b.character || x.name_native === b.character);
    return c ? castRows.find((r) => r.character_id === c.id)?.voice : undefined;
  };
  const uncast = [...new Set(blocks.filter((b) => !voiceFor(b)?.active).map((b) => b.character))];
  if (uncast.length) throw new AppError("CONFLICT", `Cast an active voice for: ${uncast.join(", ")}`);

  const sources = await episodeSources(job.workspaceId, ep.id, database);
  const mode: "video" | "script" = sources.source_video ? "video" : "script";
  let slots: (Slot | null)[] = blocks.map(() => null);
  if (mode === "video") {
    if (sources.source_timing) {
      slots = slotsFromCues(parseSrt((await store.get(sources.source_timing.storage_key)).toString("utf8")), blocks.length, job.slackMs ?? DEFAULT_SLACK_MS);
    } else {
      const [ws] = await database.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, job.workspaceId));
      throw new AppError(
        "CONFLICT",
        ws?.settings?.flags?.stt_alignment
          ? "Speech-to-text alignment isn't available yet. Upload an SRT of the original dialogue."
          : "Video mode needs the original dialogue timing: upload an SRT of the source-language dialogue.",
      );
    }
  }

  const [dubRow] = await database
    .insert(dubJobs)
    .values({ workspace_id: job.workspaceId, episode_id: ep.id, localization_id: loc.id, status: "running", started_at: new Date() })
    .returning();
  // Hold credits for the expected length (video duration, else the script estimate); the
  // finished length is charged at the end.
  const expectedMs = sources.source_video?.duration_ms ?? (ep.content as { est_total_ms?: number }).est_total_ms ?? 60_000;
  const reservation = await credits.reserve({ workspaceId: job.workspaceId, ms: expectedMs, reason: "dub", ref: `dub:${dubRow.id}` }, database).catch(async (err) => {
    await database.update(dubJobs).set({ status: "failed", finished_at: new Date(), logs: { error: String(err instanceof Error ? err.message : err).slice(0, 500) } }).where(eq(dubJobs.id, dubRow.id));
    throw err;
  });
  const dir = await mkdtemp(path.join(tmpdir(), "kissa-dub-"));
  const logs: DubLineLog[] = [];
  const warnings: string[] = [];
  let cost = 0;
  try {
    // ---- a) synthesis (cached) + b) timing fit --------------------------------------
    const placed: { file: string; start_ms: number; dur_ms: number }[] = [];
    const durations: number[] = [];
    for (const [i, b] of blocks.entries()) {
      const line = byBlock.get(b.id)!;
      const v = voiceFor(b)!;
      let text = stripTags(line.target_text!);
      const slot = slots[i];
      const flags: string[] = [];
      let rephrases = 0;
      const synth = async (t: string) => {
        const key = `${job.workspaceId}/tts-cache/${ttsCacheKey({ provider: v.provider, voice: v.provider_voice_id, language: lang, text: t, take: job.takes?.[b.id] })}.wav`;
        let audio: Buffer;
        let cached = true;
        if (await store.head(key)) audio = await store.get(key);
        else {
          cached = false;
          const r = await synthesizeLogged(deps, v.provider as TtsProviderId, { voiceId: v.provider_voice_id, text: t, language: lang === "hinglish" ? "hi" : lang }, { workspaceId: job.workspaceId, userId: job.userId, purpose: "dub" });
          cost += ttsCost(deps, v.provider as TtsProviderId, r.model, r.chars);
          audio = r.audio;
          await store.put(key, audio, "audio/wav");
        }
        const raw = path.join(dir, `raw-${i}-${rephrases}.wav`);
        const norm = path.join(dir, `line-${i}-${rephrases}.wav`);
        await writeFile(raw, audio);
        await ff(normalizeArgs(raw, norm));
        return { file: norm, ms: wavInfo(await readFile(norm)).durationMs, cached };
      };
      let take = await synth(text);
      let tempo = 1;
      let ratio = 1;
      if (slot) {
        let d = fitDecision(take.ms, slot.slot_ms);
        while (d.action === "rephrase" && rephrases < MAX_REPHRASES) {
          rephrases++;
          const target = Math.max(4, Math.floor(graphemeCount(text) / d.ratio));
          const p = prompts().render("loc.rephrase_fit", { lang: LANGUAGE_LABELS[lang] ?? lang, target_graphemes: String(target), character: b.character, line: text });
          const { data } = await deps.gateway.generateStructured(
            { feature: "loc.rephrase_fit", system: p.system, messages: [{ role: "user", content: p.user }], maxTokens: 400, jsonMode: true, language: lang, workspaceId: job.workspaceId, userId: job.userId, promptId: p.id, promptVersion: p.version },
            rephraseSchema,
          );
          text = data.line.normalize("NFC").trim();
          take = await synth(text);
          d = fitDecision(take.ms, slot.slot_ms);
        }
        ratio = d.ratio;
        if (d.action !== "fits") {
          tempo = Math.min(MAX_TEMPO, d.ratio);
          const out = path.join(dir, `fit-${i}.wav`);
          await ff(atempoArgs(take.file, out, tempo));
          take = { ...take, file: out, ms: wavInfo(await readFile(out)).durationMs };
          if (d.ratio > MAX_TEMPO) flags.push("overflow");
        }
        if (tempo > 1.1) flags.push("sped_up");
        if (rephrases) {
          flags.push("rephrased");
          await database
            .update(translatedLines)
            .set({ target_text: text, notes: [line.notes, `Shortened to fit the dub (${rephrases}x).`].filter(Boolean).join(" ") })
            .where(eq(translatedLines.id, line.id));
        }
      } else if (mode === "video") flags.push("no_slot");
      durations.push(take.ms);
      placed.push({ file: take.file, start_ms: slot?.start_ms ?? 0, dur_ms: take.ms });
      logs.push({ block_id: b.id, character: b.character, voice_id: v.id, text, start_ms: 0, end_ms: 0, tts_ms: take.ms, slot_ms: slot?.slot_ms ?? null, ratio: Math.round(ratio * 1000) / 1000, tempo: Math.round(tempo * 1000) / 1000, rephrases, cached: take.cached, flags });
      await progress(5 + (60 * (i + 1)) / blocks.length);
    }
    // Script-first: lay lines out sequentially (no-slot lines in video mode follow the previous one).
    if (mode === "script") {
      const starts = sequentialStarts(durations, job.gapMs ?? DEFAULT_GAP_MS, 300);
      placed.forEach((p, i) => (p.start_ms = starts[i]));
    } else {
      placed.forEach((p, i) => {
        if (!slots[i]) p.start_ms = i ? placed[i - 1].start_ms + placed[i - 1].dur_ms + (job.gapMs ?? DEFAULT_GAP_MS) : 0;
      });
    }
    placed.forEach((p, i) => {
      logs[i].start_ms = p.start_ms;
      logs[i].end_ms = p.start_ms + p.dur_ms;
    });

    // ---- c) dialogue stem, d) mix, e) video --------------------------------------
    const files: Record<string, string> = {};
    const bedAsset = sources.mne ?? sources.original_mix;
    let bedFile: string | undefined;
    let totalMs = Math.max(...logs.map((l) => l.end_ms)) + 500;
    if (sources.source_video) {
      files.source_video = path.join(dir, "source.mp4");
      await writeFile(files.source_video, await store.get(sources.source_video.storage_key));
      totalMs = Math.max((await probe(files.source_video)).duration_ms, 1000);
    }
    if (bedAsset) {
      bedFile = path.join(dir, "bed.audio");
      await writeFile(bedFile, await store.get(bedAsset.storage_key));
      if (mode === "script") totalMs = Math.max(totalMs, (await probe(bedFile)).duration_ms);
      if (!sources.mne) warnings.push("Mixed over the original full mix: the original dialogue may bleed through.");
    }
    files.dialogue = path.join(dir, `dialogue_${lang}.wav`);
    await ff(stemArgs(placed.map((p) => ({ file: p.file, start_ms: p.start_ms })), files.dialogue, totalMs), 300_000);
    await progress(75);
    files.mix = path.join(dir, `mix_${lang}.wav`);
    await ff(mixArgs({ dialogue: files.dialogue, bed: bedFile, bedKind: sources.mne ? "mne" : "original", output: files.mix, durationMs: totalMs }), 300_000);
    // ---- compliance: consent pre-check, label, metadata (Prompt 16) ----------------
    const voiceIds = [...new Set(logs.map((l) => l.voice_id))];
    const usedVoices = voiceIds.length ? await database.select({ provider: voices.provider }).from(voices).where(inArray(voices.id, voiceIds)) : [];
    const finalize = deps.finalize ?? finalizeMedia;
    const fin = (file: string, kind: "video" | "audio" | "srt") =>
      finalize(
        { file, kind, workspaceId: job.workspaceId, seriesId: s.id, language: lang, voiceIds, components: ["dub"], models: usedVoices.map((v) => `tts:${v.provider}`), declaration: job.declaration ?? null },
        { database, ffmpeg: ff, probe },
      );
    const manifests: Record<string, Finalized> = {};
    manifests.mix = await fin(files.mix, "audio");
    if (files.source_video) {
      files.video = path.join(dir, `episode_${ep.number}_${lang}.mp4`);
      await ff(muxArgs(files.source_video, files.mix, files.video), 300_000);
      manifests.video = await fin(files.video, "video");
    }
    await progress(88);

    // ---- f) SRT from the actual placements ---------------------------------------
    const timings = new Map(logs.map((l) => [l.block_id, { start_ms: l.start_ms, end_ms: l.end_ms }]));
    const sub = await episodeSubtitles(job.workspaceId, loc.id, ep.id, {}, { database, timings });
    if (sub.errors.length) warnings.push(`${sub.errors.length} subtitle issue(s), e.g. cue ${sub.errors[0].cue}: ${sub.errors[0].message}`);

    files.srt = path.join(dir, `episode_${ep.number}_${lang}.srt`);
    await writeFile(files.srt, sub.srt, "utf8");
    manifests.srt = await fin(files.srt, "srt");

    // ---- g) assets + dub_jobs row --------------------------------------------------
    const save = async (role: string, kind: "dialogue_stem" | "mix" | "video" | "srt", body: Buffer, mime: string, filename: string, durationMs?: number, extra: Record<string, unknown> = {}) => {
      const id = randomUUID();
      const key = assetKey(job.workspaceId, "dubs", id, filename);
      await store.put(key, body, mime);
      await database.insert(mediaAssets).values({
        id,
        workspace_id: job.workspaceId,
        series_id: s.id,
        episode_id: ep.id,
        kind,
        storage_key: key,
        mime,
        bytes: body.length,
        duration_ms: durationMs ?? null,
        checksum_sha256: createHash("sha256").update(body).digest("hex"),
        language: lang,
        metadata: { role, dub_job_id: dubRow.id, ai_generated: true, ai_components: { dub: true }, voice_ids: voiceIds, filename, ...extra },
      });
      const m = manifests[role];
      if (m) {
        await recordManifest(database, id, m);
        if (m.sidecar) await store.put(`${key}.provenance.json`, m.sidecar, "application/json");
      }
      return id;
    };
    const n = String(ep.number).padStart(3, "0");
    await save("dialogue_stem", "dialogue_stem", await readFile(files.dialogue), "audio/wav", `ep${n}_dialogue_${lang}.wav`, totalMs);
    const mixId = await save("mix", "mix", await readFile(files.mix), "audio/wav", `ep${n}_mix_${lang}.wav`, (await probe(files.mix)).duration_ms);
    let outputId = mixId;
    if (files.video) {
      const vp = await probe(files.video);
      const fps = vp.streams.find((x) => x.type === "video")?.fps;
      outputId = await save("video", "video", await readFile(files.video), "video/mp4", `episode_${ep.number}_${lang}.mp4`, vp.duration_ms, fps ? { fps } : {});
    }
    await save("srt", "srt", Buffer.from(sub.srt, "utf8"), "application/x-subrip", `ep${n}_${lang}.srt`);

    // ---- h) credits, speech rate, status ------------------------------------------
    await credits.commit(reservation.reservation, totalMs, database);
    const spokenMs = logs.reduce((a, l) => a + l.tts_ms * l.tempo, 0);
    const measured = logs.reduce((a, l) => a + graphemeCount(l.text), 0) / (spokenMs / 1000);
    await database.transaction(async (tx) => {
      const [ws] = await tx.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, job.workspaceId)).for("update");
      const settings = ws?.settings ?? {};
      const rates = { ...(settings.speech_rates ?? {}), [lang]: rollingRate(settings.speech_rates?.[lang], measured) };
      await tx.update(workspaces).set({ settings: { ...settings, speech_rates: rates } }).where(eq(workspaces.id, job.workspaceId));
    });
    await database
      .update(dubJobs)
      .set({ status: "done", cost_paise: cost, output_asset_id: outputId, finished_at: new Date(), logs: { mode, lines: logs, warnings, total_ms: totalMs, credits_ms: totalMs } })
      .where(eq(dubJobs.id, dubRow.id));
    if (loc.status !== "delivered") await database.update(localizations).set({ status: "qa" }).where(eq(localizations.id, loc.id));
    await audit({ workspaceId: job.workspaceId, actorId: job.userId, action: "dub.completed", target: { type: "dub_job", id: dubRow.id }, payload: { episode: ep.number, language: lang, cost_paise: cost, mode, minutes: Math.round(totalMs / 600) / 100 } }, database);
    await progress(100);
    return { dub_job_id: dubRow.id, output_asset_id: outputId, cost_paise: cost, mode, flagged: logs.filter((l) => l.flags.length).length };
  } catch (err) {
    await credits.release(reservation.reservation, database);
    await database
      .update(dubJobs)
      .set({ status: "failed", cost_paise: cost, finished_at: new Date(), logs: { mode, lines: logs, warnings, error: String(err).slice(0, 500) } })
      .where(eq(dubJobs.id, dubRow.id));
    throw err;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Job 'media.probe': duration and streams of an uploaded source file. */
export async function probeAsset(data: { workspaceId: string; assetId: string }, deps: { database?: DB; storage?: ObjectStorage; probe?: typeof defaultProbe } = {}) {
  const database = deps.database ?? defaultDb();
  const [a] = await database.select().from(mediaAssets).where(and(eq(mediaAssets.id, data.assetId), eq(mediaAssets.workspace_id, data.workspaceId)));
  if (!a) throw new AppError("NOT_FOUND", "Asset not found");
  const dir = await mkdtemp(path.join(tmpdir(), "kissa-probe-"));
  try {
    const file = path.join(dir, "in");
    await writeFile(file, await (deps.storage ?? defaultStorage()).get(a.storage_key));
    const p = await (deps.probe ?? defaultProbe)(file);
    await database.update(mediaAssets).set({ duration_ms: p.duration_ms, metadata: { ...(a.metadata as object), probe: p } }).where(eq(mediaAssets.id, a.id));
    return p;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

