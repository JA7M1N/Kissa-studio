/**
 * SRT subtitles (client-safe, pure). Lines are wrapped at word boundaries
 * (Intl.Segmenter 'word'), never inside a grapheme cluster; long lines are split into
 * several cues sharing the line's time; every cue respects min/max duration and the
 * reading-speed cap where the timing allows.
 */
import { graphemes, graphemeCount } from "../text";

export interface TimedLine {
  text: string;
  start_ms: number;
  end_ms: number;
  speaker?: string | null;
  /** Prefix the speaker's name (off-screen voices). */
  prefix_speaker?: boolean;
}

export interface SrtOptions {
  maxLines: number;
  maxChars: number;
  minMs: number;
  maxMs: number;
  /** graphemes per second */
  cpsCap: number;
}

export const DEFAULT_SRT: SrtOptions = { maxLines: 2, maxChars: 36, minMs: 1000, maxMs: 6000, cpsCap: 17 };

export interface Cue {
  index: number;
  start_ms: number;
  end_ms: number;
  lines: string[];
}

function words(text: string): string[] {
  const seg = new Intl.Segmenter("und", { granularity: "word" });
  // merge whitespace into the previous token so wrapping keeps spacing sane
  const out: string[] = [];
  for (const { segment } of seg.segment(text)) {
    if (/^\s+$/.test(segment) && out.length) out[out.length - 1] += " ";
    else if (/^[^\p{L}\p{M}\p{N}]+$/u.test(segment) && out.length && !/\s$/.test(out[out.length - 1])) out[out.length - 1] += segment;
    else out.push(segment);
  }
  return out;
}

/** Break text into display lines of at most `max` graphemes. */
export function wrap(text: string, max: number): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const w of words(text.replace(/\s+/g, " ").trim())) {
    const candidate = cur + w;
    if (graphemeCount(candidate.trimEnd()) <= max) {
      cur = candidate;
      continue;
    }
    if (cur.trim()) lines.push(cur.trim());
    cur = "";
    // a single word longer than a line: hard-break at grapheme boundaries
    let rest = graphemes(w.trimEnd());
    while (rest.length > max) {
      lines.push(rest.slice(0, max).join(""));
      rest = rest.slice(max);
    }
    cur = rest.join("") + (/\s$/.test(w) ? " " : "");
  }
  if (cur.trim()) lines.push(cur.trim());
  return lines;
}

/** Turn timed lines into cues. */
export function buildCues(lines: TimedLine[], opts: SrtOptions = DEFAULT_SRT): Cue[] {
  const cues: Omit<Cue, "index">[] = [];
  for (const l of lines) {
    const text = `${l.prefix_speaker && l.speaker ? `${l.speaker}: ` : ""}${l.text}`.trim();
    if (!text) continue;
    const display = wrap(text, opts.maxChars);
    const groups: string[][] = [];
    for (let i = 0; i < display.length; i += opts.maxLines) groups.push(display.slice(i, i + opts.maxLines));
    const total = Math.max(l.end_ms - l.start_ms, opts.minMs * groups.length);
    const weights = groups.map((g) => graphemeCount(g.join("")));
    const sum = weights.reduce((a, b) => a + b, 0) || 1;
    let t = l.start_ms;
    groups.forEach((g, i) => {
      const share = Math.round((total * weights[i]) / sum);
      // stretch toward the reading-speed cap; the overlap pass trims it back if the next line is close
      const readMs = Math.ceil((weights[i] / opts.cpsCap) * 1000);
      const dur = Math.min(opts.maxMs, Math.max(opts.minMs, share, readMs));
      cues.push({ start_ms: t, end_ms: t + dur, lines: g });
      t += share;
    });
  }
  // no overlaps: trim each cue to the next start (keep ≥ 1 ms gap)
  cues.sort((a, b) => a.start_ms - b.start_ms);
  for (let i = 0; i < cues.length - 1; i++) if (cues[i].end_ms > cues[i + 1].start_ms) cues[i].end_ms = Math.max(cues[i].start_ms + 1, cues[i + 1].start_ms - 1);
  return cues.map((c, i) => ({ ...c, index: i + 1 }));
}

export function formatTime(ms: number): string {
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const r = ms % 1000;
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)},${p(r, 3)}`;
}

export function toSrt(cues: Cue[], opts: { bom?: boolean; crlf?: boolean } = {}): string {
  const nl = opts.crlf ? "\r\n" : "\n";
  const body = cues.map((c) => [String(c.index), `${formatTime(c.start_ms)} --> ${formatTime(c.end_ms)}`, ...c.lines].join(nl)).join(nl + nl) + nl;
  return (opts.bom ? "\uFEFF" : "") + body.normalize("NFC");
}

/** Advanced SubStation sidecar for burn-in (ffmpeg + libass). */
export function toAss(cues: Cue[], style: { font: string; fontSize?: number; title?: string }): string {
  const t = (ms: number) => {
    const cs = Math.round(ms / 10);
    const h = Math.floor(cs / 360000);
    const m = Math.floor((cs % 360000) / 6000);
    const s = Math.floor((cs % 6000) / 100);
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
  };
  return [
    "[Script Info]",
    `Title: ${style.title ?? "Kissa subtitles"}`,
    "ScriptType: v4.00+",
    "PlayResX: 1080",
    "PlayResY: 1920",
    "WrapStyle: 2",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Default,${style.font},${style.fontSize ?? 58},&H00FFFFFF,&H000000FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,3,1,2,60,60,320,1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...cues.map((c) => `Dialogue: 0,${t(c.start_ms)},${t(c.end_ms)},Default,,0,0,0,,${c.lines.join("\\N").replace(/[{}]/g, "")}`),
    "",
  ].join("\n");
}

export interface SrtError {
  cue: number;
  kind: "parse" | "overlap" | "too_fast" | "too_long" | "too_many_lines" | "too_short" | "too_long_duration";
  message: string;
}

function parseTime(s: string): number | null {
  const m = s.trim().match(/^(\d{2}):(\d{2}):(\d{2})[,.](\d{3})$/);
  return m ? Number(m[1]) * 3_600_000 + Number(m[2]) * 60_000 + Number(m[3]) * 1000 + Number(m[4]) : null;
}

/** Validate an SRT document against the subtitle rules. */
export function validateSrt(text: string, opts: SrtOptions = DEFAULT_SRT): SrtError[] {
  const errors: SrtError[] = [];
  const blocks = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim().split(/\n{2,}/).filter(Boolean);
  let prevEnd = -1;
  blocks.forEach((b, i) => {
    const rows = b.split("\n");
    const n = Number(rows[0]) || i + 1;
    const times = rows[1]?.split("-->");
    const start = times ? parseTime(times[0]) : null;
    const end = times && times[1] ? parseTime(times[1]) : null;
    if (start === null || end === null || end <= start) {
      errors.push({ cue: n, kind: "parse", message: "Bad or empty time range" });
      return;
    }
    const lines = rows.slice(2);
    if (start < prevEnd) errors.push({ cue: n, kind: "overlap", message: `Starts ${prevEnd - start} ms before the previous cue ends` });
    prevEnd = end;
    if (lines.length > opts.maxLines) errors.push({ cue: n, kind: "too_many_lines", message: `${lines.length} lines (max ${opts.maxLines})` });
    for (const l of lines) if (graphemeCount(l) > opts.maxChars) errors.push({ cue: n, kind: "too_long", message: `Line has ${graphemeCount(l)} characters (max ${opts.maxChars})` });
    const dur = end - start;
    if (dur < opts.minMs - 1) errors.push({ cue: n, kind: "too_short", message: `Shown for ${dur} ms (min ${opts.minMs})` });
    if (dur > opts.maxMs) errors.push({ cue: n, kind: "too_long_duration", message: `Shown for ${dur} ms (max ${opts.maxMs})` });
    const cps = graphemeCount(lines.join("")) / (dur / 1000);
    if (cps > opts.cpsCap + 0.01) errors.push({ cue: n, kind: "too_fast", message: `${cps.toFixed(1)} characters/second (max ${opts.cpsCap})` });
  });
  return errors;
}

/** Parse SRT into cues (lenient: BOM, CRLF, "." or "," millis). Bad blocks are skipped. */
export function parseSrt(text: string): Cue[] {
  const out: Cue[] = [];
  for (const b of text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim().split(/\n{2,}/)) {
    const rows = b.split("\n");
    const ti = rows.findIndex((r) => r.includes("-->"));
    if (ti < 0) continue;
    const [a, z] = rows[ti].split("-->");
    const start = parseTime(a);
    const end = parseTime(z.trim().split(/\s+/)[0]);
    if (start === null || end === null || end <= start) continue;
    out.push({ index: out.length + 1, start_ms: start, end_ms: end, lines: rows.slice(ti + 1) });
  }
  return out.sort((x, y) => x.start_ms - y.start_ms).map((c, i) => ({ ...c, index: i + 1 }));
}
