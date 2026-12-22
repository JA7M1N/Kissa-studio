/**
 * ffmpeg / ffprobe wrappers with timeouts and stderr capture, plus pure command builders
 * (snapshot-tested). All audio is 48 kHz; dialogue is mono, mixes are stereo.
 */
import { spawn } from "node:child_process";

export const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
export const FFPROBE = process.env.FFPROBE_PATH ?? "ffprobe";

export class FfmpegError extends Error {
  constructor(
    message: string,
    public readonly stderr: string,
    public readonly code: number | null,
  ) {
    super(message);
    this.name = "FfmpegError";
  }
}

export function run(bin: string, args: string[], timeoutMs = 120_000): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => {
      stderr += d;
      if (stderr.length > 64_000) stderr = stderr.slice(-32_000);
    });
    const timer = setTimeout(() => {
      p.kill("SIGKILL");
      reject(new FfmpegError(`${bin} timed out after ${timeoutMs} ms`, stderr, null));
    }, timeoutMs);
    p.on("error", (err) => {
      clearTimeout(timer);
      reject(new FfmpegError(`${bin} failed to start: ${err.message}`, stderr, null));
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new FfmpegError(`${bin} exited with ${code}: ${stderr.trim().split("\n").slice(-3).join(" | ")}`, stderr, code));
    });
  });
}

export const ffmpeg = (args: string[], timeoutMs?: number) => run(FFMPEG, ["-hide_banner", "-nostdin", "-y", "-loglevel", "error", ...args], timeoutMs);

export interface Probe {
  duration_ms: number;
  tags?: Record<string, string>;
  streams: { type: string; codec: string; sample_rate?: number; channels?: number; width?: number; height?: number; fps?: number; frames?: number }[];
}

function rate(r?: string): number | undefined {
  if (!r) return undefined;
  const [n, d] = r.split("/").map(Number);
  const v = d ? n / d : n;
  return Number.isFinite(v) && v > 0 ? Math.round(v * 1000) / 1000 : undefined;
}

export async function probe(file: string): Promise<Probe> {
  const { stdout } = await run(FFPROBE, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], 30_000);
  const j = JSON.parse(stdout) as {
    format?: { duration?: string; tags?: Record<string, string> };
    streams?: { codec_type: string; codec_name: string; sample_rate?: string; channels?: number; width?: number; height?: number; avg_frame_rate?: string; r_frame_rate?: string; nb_frames?: string }[];
  };
  return {
    duration_ms: Math.round(Number(j.format?.duration ?? 0) * 1000),
    tags: Object.fromEntries(Object.entries(j.format?.tags ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
    streams: (j.streams ?? []).map((s) => ({
      type: s.codec_type,
      codec: s.codec_name,
      sample_rate: s.sample_rate ? Number(s.sample_rate) : undefined,
      channels: s.channels,
      width: s.width,
      height: s.height,
      fps: s.codec_type === "video" ? (rate(s.avg_frame_rate) ?? rate(s.r_frame_rate)) : undefined,
      frames: s.nb_frames ? Number(s.nb_frames) : undefined,
    })),
  };
}

// ---------------------------------------------------------------------------
// Builders (pure)
// ---------------------------------------------------------------------------

/** Pitch-preserving speed-up; ratio is clamped to atempo's 0.5..2 per filter. */
export function atempoArgs(input: string, output: string, ratio: number): string[] {
  const r = Math.max(0.5, Math.min(2, ratio));
  return ["-i", input, "-filter:a", `atempo=${r.toFixed(4)}`, "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", output];
}

/** Normalise any vendor WAV to 48 kHz mono PCM16. */
export function normalizeArgs(input: string, output: string): string[] {
  return ["-i", input, "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", output];
}

/**
 * Dialogue stem: each line delayed to its start on a silent bed of `totalMs`, summed
 * without normalisation (lines don't overlap).
 */
export function stemArgs(lines: { file: string; start_ms: number }[], output: string, totalMs: number): string[] {
  const args: string[] = ["-f", "lavfi", "-t", (totalMs / 1000).toFixed(3), "-i", "anullsrc=r=48000:cl=mono"];
  for (const l of lines) args.push("-i", l.file);
  const parts = lines.map((l, i) => `[${i + 1}:a]adelay=${Math.max(0, Math.round(l.start_ms))}:all=1[d${i}]`);
  const inputs = ["[0:a]", ...lines.map((_, i) => `[d${i}]`)].join("");
  const filter = [...parts, `${inputs}amix=inputs=${lines.length + 1}:duration=first:normalize=0[out]`].join(";");
  return [...args, "-filter_complex", filter, "-map", "[out]", "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", output];
}

export const LOUDNORM = "loudnorm=I=-16:TP=-1.5:LRA=11";

/**
 * Mix dialogue over a bed. bed='mne': music & effects, ducked under dialogue.
 * bed='original': the original full mix ducked about 12 dB (original dialogue may bleed).
 * No bed: dialogue only, loudness-normalised.
 */
export function mixArgs(p: { dialogue: string; bed?: string; bedKind?: "mne" | "original"; output: string; durationMs?: number }): string[] {
  // loudnorm can drop the last few hundred ms on some builds: pad and cut to the exact length.
  const fix = p.durationMs ? ",apad" : "";
  const len = p.durationMs ? ["-t", (p.durationMs / 1000).toFixed(3)] : [];
  if (!p.bed) return ["-i", p.dialogue, "-filter_complex", `[0:a]aresample=48000,${LOUDNORM}${fix}[out]`, "-map", "[out]", ...len, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", p.output];
  const duck = p.bedKind === "original" ? "sidechaincompress=threshold=0.02:ratio=20:attack=20:release=300:makeup=1" : "sidechaincompress=threshold=0.05:ratio=8:attack=20:release=300";
  const filter = [
    "[1:a]aresample=48000,asplit=2[sc][dlg]",
    `[0:a]aresample=48000[bed]`,
    `[bed][sc]${duck}[ducked]`,
    `[ducked][dlg]amix=inputs=2:duration=longest:normalize=0,${LOUDNORM}${fix}[out]`,
  ].join(";");
  return ["-i", p.bed, "-i", p.dialogue, "-filter_complex", filter, "-map", "[out]", ...len, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", p.output];
}

/** Put the new mix under the edited video: copy video, AAC 192k. */
export function muxArgs(video: string, audio: string, output: string): string[] {
  return ["-i", video, "-i", audio, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", "-shortest", output];
}

/** Integrated loudness (LUFS) of a file, for QA and tests. */
export async function measureLufs(file: string): Promise<number> {
  const { stderr } = await run(FFMPEG, ["-hide_banner", "-nostdin", "-i", file, "-af", "ebur128=framelog=quiet", "-f", "null", "-"], 60_000);
  const m = /I:\s+(-?[\d.]+) LUFS/.exec(stderr.slice(stderr.lastIndexOf("Summary")));
  return m ? Number(m[1]) : NaN;
}

// ---------------------------------------------------------------------------
// Lip-sync cut & splice (frame-accurate, video-only pieces + one audio track)
// ---------------------------------------------------------------------------

export interface VideoGeom {
  fps: number;
  width: number;
  height: number;
}

const encodeV = (g: VideoGeom) => ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-r", String(g.fps), "-an"];

/** Frames [startFrame, endFrame) of the source, re-encoded at source fps and size. */
export function pieceArgs(input: string, output: string, startFrame: number, endFrame: number, g: VideoGeom): string[] {
  return ["-i", input, "-vf", `trim=start_frame=${startFrame}:end_frame=${endFrame},setpts=PTS-STARTPTS,scale=${g.width}:${g.height},setsar=1`, ...encodeV(g), output];
}

/** Cut the dubbed audio for a segment (what the lip-sync model should mouth). */
export function cutAudioArgs(input: string, output: string, startMs: number, endMs: number): string[] {
  return ["-i", input, "-ss", (startMs / 1000).toFixed(3), "-to", (endMs / 1000).toFixed(3), "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", output];
}

/** Conform a vendor result to exactly `frames` frames at source fps and size (pads by cloning the last frame). */
export function conformArgs(input: string, output: string, frames: number, g: VideoGeom): string[] {
  return ["-i", input, "-vf", `fps=${g.fps},scale=${g.width}:${g.height},setsar=1,tpad=stop_mode=clone:stop=${frames}`, "-frames:v", String(frames), ...encodeV(g), output];
}

export function concatArgs(listFile: string, output: string): string[] {
  return ["-f", "concat", "-safe", "0", "-i", listFile, "-c", "copy", output];
}

/** Frame boundaries for a set of segments (ms -> frame index at fps). */
export function frameOf(ms: number, fps: number): number {
  return Math.round((ms / 1000) * fps);
}

export function videoGeom(p: Probe): VideoGeom {
  const v = p.streams.find((s) => s.type === "video");
  if (!v?.width || !v.height) throw new Error("No video stream");
  return { fps: v.fps ?? 25, width: v.width, height: v.height };
}
