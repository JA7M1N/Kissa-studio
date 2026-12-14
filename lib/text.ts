/**
 * Unicode text utilities (client-safe).
 * - Always NFC-normalise user and LLM text.
 * - Count user-visible characters with graphemeCount(), never String.length.
 * - ZWJ (U+200D) and ZWNJ (U+200C) are preserved: they change Indic shaping.
 */

export type ScriptCode =
  | "Deva"
  | "Taml"
  | "Telu"
  | "Knda"
  | "Mlym"
  | "Beng"
  | "Gujr"
  | "Guru"
  | "Orya"
  | "Latn"
  | "Mixed";

export const ZWJ = "‍";
export const ZWNJ = "‌";

/** NFC-normalise. NFC never removes ZWJ/ZWNJ, so they survive. */
export function nfc(s: string): string {
  return s.normalize("NFC");
}

const segmenters = new Map<string, Intl.Segmenter>();
function segmenter(locale: string): Intl.Segmenter {
  let seg = segmenters.get(locale);
  if (!seg) {
    seg = new Intl.Segmenter(locale, { granularity: "grapheme" });
    segmenters.set(locale, seg);
  }
  return seg;
}

/** Split into user-perceived characters (extended grapheme clusters). */
export function graphemes(s: string, locale = "en"): string[] {
  return Array.from(segmenter(locale).segment(nfc(s)), (x) => x.segment);
}

/** Number of user-perceived characters. Use this for every limit shown to users. */
export function graphemeCount(s: string, locale = "en"): number {
  let n = 0;
  for (const _ of segmenter(locale).segment(nfc(s))) n++;
  return n;
}

type Block = { script: Exclude<ScriptCode, "Mixed">; from: number; to: number };

/** Unicode block ranges for the scripts we support. */
const BLOCKS: Block[] = [
  { script: "Deva", from: 0x0900, to: 0x097f },
  { script: "Deva", from: 0xa8e0, to: 0xa8ff }, // Devanagari Extended
  { script: "Beng", from: 0x0980, to: 0x09ff },
  { script: "Guru", from: 0x0a00, to: 0x0a7f },
  { script: "Gujr", from: 0x0a80, to: 0x0aff },
  { script: "Orya", from: 0x0b00, to: 0x0b7f },
  { script: "Taml", from: 0x0b80, to: 0x0bff },
  { script: "Telu", from: 0x0c00, to: 0x0c7f },
  { script: "Knda", from: 0x0c80, to: 0x0cff },
  { script: "Mlym", from: 0x0d00, to: 0x0d7f },
  { script: "Latn", from: 0x0041, to: 0x005a },
  { script: "Latn", from: 0x0061, to: 0x007a },
  { script: "Latn", from: 0x00c0, to: 0x024f }, // Latin-1 letters + Extended-A/B
  { script: "Latn", from: 0x1e00, to: 0x1eff }, // Latin Extended Additional (IAST etc.)
];

/** Characters shared by all Indic scripts: danda, double danda. Treated as neutral. */
const NEUTRAL = new Set([0x0964, 0x0965, 0x00d7, 0x00f7]);

export function scriptOf(cp: number): Exclude<ScriptCode, "Mixed"> | null {
  if (NEUTRAL.has(cp)) return null;
  for (const b of BLOCKS) if (cp >= b.from && cp <= b.to) return b.script;
  return null;
}

/** Count code points per script, ignoring digits, punctuation, spaces, emoji, ZWJ/ZWNJ. */
export function scriptCounts(s: string): Partial<Record<Exclude<ScriptCode, "Mixed">, number>> {
  const counts: Partial<Record<Exclude<ScriptCode, "Mixed">, number>> = {};
  for (const ch of nfc(s)) {
    const sc = scriptOf(ch.codePointAt(0)!);
    if (sc) counts[sc] = (counts[sc] ?? 0) + 1;
  }
  return counts;
}

/**
 * Dominant script of a string. Returns 'Mixed' when no single script covers at least
 * `threshold` (default 90%) of script characters. Strings with no letters return 'Latn'.
 */
export function detectScript(s: string, threshold = 0.9): ScriptCode {
  const counts = scriptCounts(s);
  const entries = Object.entries(counts) as [Exclude<ScriptCode, "Mixed">, number][];
  const total = entries.reduce((a, [, n]) => a + n, 0);
  if (total === 0) return "Latn";
  entries.sort((a, b) => b[1] - a[1]);
  const [top, n] = entries[0];
  return n / total >= threshold ? top : "Mixed";
}

/** Common romanised Hindi/Urdu words used to spot Roman-script Hinglish (words that are also English, like "the", "to", "main", are left out). */
const ROMAN_HINDI = new Set(
  (
    "hai hain tha thi hoon hun nahi nahin nhi kya kyun kyon kaise kahan kab kaun " +
    "mai mein mera meri mere tera teri tere tum tu aap hum humara hamara uska uski unka " +
    "ka ki ke ko se par pe aur ya bhi toh yeh ye woh wo voh vo na yaar bhai didi maa papa " +
    "accha acha theek thik chal chalo karo kar kiya karna raha rahi rahe gaya gayi abhi kabhi " +
    "bas bilkul sach jaldi ruko dekho suno bolo pata matlab arre arey haan ji"
  ).split(" "),
);
/** Common English words that rarely appear in romanised Hindi. */
const ENGLISH = new Set(
  (
    "the is are was were you your i me my we our they this that what why how when where " +
    "please sorry okay ok office meeting boss sir madam phone call party job salary love " +
    "sorry thank thanks today tomorrow important deal company family problem actually " +
    "seriously really just right wait done good bad time money"
  ).split(" "),
);

/**
 * True when text mixes languages/scripts: either two or more scripts each with a
 * meaningful share (≥ 10%), or Roman text that contains both romanised Hindi and
 * English words (Roman Hinglish).
 */
export function isCodeMixed(s: string): boolean {
  const counts = Object.values(scriptCounts(s));
  const total = counts.reduce((a, n) => a + n, 0);
  if (total === 0) return false;
  const significant = counts.filter((n) => n / total >= 0.1).length;
  if (significant >= 2) return true;
  if (detectScript(s) !== "Latn") return false;
  const words = nfc(s).toLowerCase().match(/[a-z']+/g) ?? [];
  let hi = 0;
  let en = 0;
  for (const w of words) {
    if (ROMAN_HINDI.has(w)) hi++;
    else if (ENGLISH.has(w)) en++;
  }
  return hi > 0 && en > 0;
}
