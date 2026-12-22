/**
 * Glossary locking for machine translation (client-safe, pure). Terms are swapped for
 * placeholders ⟦G1⟧ before translation and restored afterwards, so names and series
 * terms are never mistranslated. A placeholder the translator dropped, or a term with no
 * rendering in the target language, flags the line 'glossary_missing'.
 */
export interface LockTerm {
  id: string;
  term_native: string;
  term_roman: string | null;
}

const PH = (n: number) => `⟦G${n}⟧`;
const PH_RE = /⟦G(\d+)⟧/g;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function lockGlossary(text: string, terms: LockTerm[]): { text: string; map: Record<string, string> } {
  const variants: { form: string; id: string; latin: boolean }[] = [];
  for (const t of terms) {
    if (t.term_native.trim()) variants.push({ form: t.term_native.trim(), id: t.id, latin: /^[\p{Script=Latin}\s'.-]+$/u.test(t.term_native) });
    if (t.term_roman?.trim()) variants.push({ form: t.term_roman.trim(), id: t.id, latin: true });
  }
  // longest first so "Rajgarh Palace" wins over "Rajgarh"
  variants.sort((a, b) => b.form.length - a.form.length);
  const map: Record<string, string> = {};
  const byTerm = new Map<string, string>();
  let n = 0;
  let out = text;
  for (const v of variants) {
    // Latin forms match whole words, case-insensitively; Indic forms match where they appear
    // (Indic suffixes like -ने / -को attach directly, so word boundaries don't apply).
    const re = v.latin ? new RegExp(`(?<![\\p{L}\\p{M}])${escapeRe(v.form)}(?![\\p{L}\\p{M}])`, "giu") : new RegExp(escapeRe(v.form), "gu");
    if (!re.test(out)) continue;
    re.lastIndex = 0;
    let key = byTerm.get(v.id);
    if (!key) {
      key = `G${++n}`;
      byTerm.set(v.id, key);
      map[key] = v.id;
    }
    out = out.replace(re, PH(Number(key.slice(1))));
  }
  return { text: out, map };
}

/**
 * Put terms back. `render(termId)` returns the target-language form or null when there is
 * none. Returns missing=true if a placeholder vanished or could not be rendered; any
 * unrenderable placeholder is left as the source term so the line still reads.
 */
export function restoreGlossary(
  translated: string,
  map: Record<string, string>,
  render: (termId: string) => string | null,
  fallback: (termId: string) => string,
): { text: string; missing: boolean } {
  let missing = false;
  for (const key of Object.keys(map)) if (!translated.includes(PH(Number(key.slice(1))))) missing = true;
  const text = translated.replace(PH_RE, (_m, n: string) => {
    const id = map[`G${n}`];
    if (!id) {
      missing = true;
      return "";
    }
    const r = render(id);
    if (r === null) {
      missing = true;
      return fallback(id);
    }
    return r;
  });
  return { text, missing };
}
