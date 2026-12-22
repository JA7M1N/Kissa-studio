/**
 * Tiny Roman -> Devanagari transliterator (case-insensitive) for the editor's optional Hindi input mode
 * (off by default; the OS keyboard/IME is the primary input). Loose ITRANS-style:
 * "kya haal hai" -> "क्या हाल है". Schwa is implicit between consonants that carry "a"
 * and at the end of a word.
 */
const CONSONANTS: [string, string][] = [
  ["chh", "छ"], ["kh", "ख"], ["gh", "घ"], ["ch", "च"], ["jh", "झ"], ["th", "थ"], ["dh", "ध"],
  ["ph", "फ"], ["bh", "भ"], ["sh", "श"], ["gy", "ज्ञ"],
  ["k", "क"], ["g", "ग"], ["c", "च"], ["j", "ज"], ["t", "त"], ["d", "द"], ["n", "न"],
  ["p", "प"], ["b", "ब"], ["m", "म"], ["y", "य"], ["r", "र"], ["l", "ल"], ["v", "व"], ["w", "व"], ["s", "स"], ["h", "ह"],
  ["z", "ज़"], ["f", "फ़"], ["q", "क़"], ["x", "क्स"],
];
// [roman, independent, matra]
const VOWELS: [string, string, string][] = [
  ["aa", "आ", "ा"], ["ai", "ऐ", "ै"], ["au", "औ", "ौ"], ["ee", "ई", "ी"], ["ii", "ई", "ी"], ["oo", "ऊ", "ू"], ["uu", "ऊ", "ू"],
  ["a", "अ", ""], ["i", "इ", "ि"], ["u", "उ", "ु"],
  ["e", "ए", "े"], ["o", "ओ", "ो"],
];
const VIRAMA = "्";

function match<T extends [string, ...string[]]>(list: T[], s: string, i: number): T | null {
  for (const e of list) if (s.startsWith(e[0], i)) return e;
  return null;
}

/** Transliterate one Roman word. Non-letters pass through. */
export function translitWord(raw: string): string {
  // Casual Hinglish spelling: "kya" = क्या, "rahi" = रही, "main"/"hoon" end in a nasal.
  let word = raw.toLowerCase();
  let nasal = false;
  if (/(aa|ai|ee|ii|oo|uu|au)n$/.test(word)) {
    word = word.slice(0, -1);
    nasal = true;
  } else if (word.length > 1 && /[^aeiou]a$/.test(word)) word += "a";
  else if (word.length > 1 && /[^aeiou]i$/.test(word)) word += "i";
  let out = "";
  let i = 0;
  let pendingConsonant = false; // last emitted char is a bare consonant (inherent a)
  while (i < word.length) {
    const ch = word[i];
    const c = match(CONSONANTS, word, i);
    if (c) {
      if (pendingConsonant) out += VIRAMA;
      out += c[1];
      pendingConsonant = true;
      i += c[0].length;
      continue;
    }
    const v = match(VOWELS, word, i);
    if (v) {
      out += pendingConsonant ? v[2] : v[1];
      pendingConsonant = false;
      i += v[0].length;
      continue;
    }
    out += ch;
    pendingConsonant = false;
    i++;
  }
  return nasal ? `${out}ं` : out;
}

/** Transliterate every Latin word in a string, keeping spacing and punctuation. */
export function translit(text: string): string {
  return text.replace(/[A-Za-z]+/g, (w) => translitWord(w));
}
