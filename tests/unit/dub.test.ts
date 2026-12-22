/** Dubbing decisions and ffmpeg command builders. */
import { describe, expect, it } from "vitest";
import { fitDecision, MAX_TEMPO, rollingRate, sequentialStarts, slotsFromCues, stripTags, ttsCacheKey } from "@/lib/dub/fit";
import { parseSrt } from "@/lib/loc/srt";
import { srtToVtt } from "@/lib/server/dub";
import { atempoArgs, mixArgs, muxArgs, normalizeArgs, stemArgs } from "@/worker/lib/ffmpeg";

describe("fitDecision", () => {
  it.each([
    [1000, 1000, "fits", 1],
    [1100, 1000, "stretch", 1.1],
    [1300, 1000, "rephrase", 1.3],
    [2000, 1000, "rephrase", 2],
    [900, 1000, "fits", 0.9],
  ])("tts %d ms in a %d ms slot -> %s", (tts, slot, action, ratio) => {
    const d = fitDecision(tts, slot);
    expect(d.action).toBe(action);
    expect(d.ratio).toBeCloseTo(ratio, 5);
  });
  it("caps stretching at 1.15x", () => {
    expect(fitDecision(1150, 1000).action).toBe("stretch");
    expect(fitDecision(1151, 1000).action).toBe("rephrase");
    expect(MAX_TEMPO).toBe(1.15);
  });
});

describe("slots and layout", () => {
  const cues = parseSrt("1\n00:00:01,000 --> 00:00:02,500\nएक\n\n2\n00:00:02,600 --> 00:00:04,000\nदो\n\n3\n00:00:06,000 --> 00:00:07,000\nतीन\n");
  it("adds slack but never runs into the next cue", () => {
    expect(slotsFromCues(cues, 4, 200)).toEqual([{ start_ms: 1000, slot_ms: 1600 }, { start_ms: 2600, slot_ms: 1600 }, { start_ms: 6000, slot_ms: 1200 }, null]);
  });
  it("lays script-first lines out with gaps", () => {
    expect(sequentialStarts([1000, 500, 2000], 250, 300)).toEqual([300, 1550, 2300]);
  });
});

describe("helpers", () => {
  it("strips action tags", () => {
    expect(stripTags("[whispers] सुनो… [beat]  अभी")).toBe("सुनो… अभी");
  });
  it("cache key depends on text, voice and take, not on Unicode form", () => {
    const a = ttsCacheKey({ provider: "sarvam", voice: "priya", language: "te", text: "క్షమించు" });
    expect(ttsCacheKey({ provider: "sarvam", voice: "priya", language: "te", text: "క్షమించు".normalize("NFD") })).toBe(a);
    expect(ttsCacheKey({ provider: "sarvam", voice: "priya", language: "te", text: "క్షమించు", take: 1 })).not.toBe(a);
    expect(ttsCacheKey({ provider: "sarvam", voice: "neha", language: "te", text: "క్షమించు" })).not.toBe(a);
  });
  it("keeps a rolling speech rate", () => {
    expect(rollingRate(undefined, 12)).toBe(12);
    expect(rollingRate(10, 15)).toBe(11);
    expect(rollingRate(10, NaN)).toBe(10);
  });
  it("converts SRT to VTT", () => {
    expect(srtToVtt("\uFEFF1\r\n00:00:01,000 --> 00:00:02,500\r\nएक\r\n")).toBe("WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.500\nएक\n");
  });
});

describe("ffmpeg builders", () => {
  it("builds stable commands", () => {
    expect(atempoArgs("in.wav", "out.wav", 1.1).join(" ")).toMatchInlineSnapshot(`"-i in.wav -filter:a atempo=1.1000 -ar 48000 -ac 1 -c:a pcm_s16le out.wav"`);
    expect(normalizeArgs("a.wav", "b.wav").join(" ")).toMatchInlineSnapshot(`"-i a.wav -ar 48000 -ac 1 -c:a pcm_s16le b.wav"`);
    expect(stemArgs([{ file: "l0.wav", start_ms: 300 }, { file: "l1.wav", start_ms: 2100.4 }], "dialogue.wav", 5000).join(" ")).toMatchInlineSnapshot(
      `"-f lavfi -t 5.000 -i anullsrc=r=48000:cl=mono -i l0.wav -i l1.wav -filter_complex [1:a]adelay=300:all=1[d0];[2:a]adelay=2100:all=1[d1];[0:a][d0][d1]amix=inputs=3:duration=first:normalize=0[out] -map [out] -ar 48000 -ac 1 -c:a pcm_s16le dialogue.wav"`,
    );
    expect(mixArgs({ dialogue: "d.wav", bed: "mne.wav", bedKind: "mne", output: "mix.wav" }).join(" ")).toMatchInlineSnapshot(
      `"-i mne.wav -i d.wav -filter_complex [1:a]aresample=48000,asplit=2[sc][dlg];[0:a]aresample=48000[bed];[bed][sc]sidechaincompress=threshold=0.05:ratio=8:attack=20:release=300[ducked];[ducked][dlg]amix=inputs=2:duration=longest:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11[out] -map [out] -ar 48000 -ac 2 -c:a pcm_s16le mix.wav"`,
    );
    expect(mixArgs({ dialogue: "d.wav", output: "mix.wav" }).join(" ")).toMatchInlineSnapshot(
      `"-i d.wav -filter_complex [0:a]aresample=48000,loudnorm=I=-16:TP=-1.5:LRA=11[out] -map [out] -ar 48000 -ac 2 -c:a pcm_s16le mix.wav"`,
    );
    expect(mixArgs({ dialogue: "d.wav", bed: "orig.wav", bedKind: "original", output: "m.wav" }).join(" ")).toContain("ratio=20");
    const fixed = mixArgs({ dialogue: "d.wav", bed: "mne.wav", output: "m.wav", durationMs: 6000 }).join(" ");
    expect(fixed).toContain("loudnorm=I=-16:TP=-1.5:LRA=11,apad[out]");
    expect(fixed).toContain("-map [out] -t 6.000 ");
    expect(muxArgs("v.mp4", "m.wav", "o.mp4").join(" ")).toMatchInlineSnapshot(`"-i v.mp4 -i m.wav -map 0:v:0 -map 1:a:0 -c:v copy -c:a aac -b:a 192k -ar 48000 -movflags +faststart -shortest o.mp4"`);
  });
});
