/**
 * Noto fonts embedded into the PDF HTML as base64 @font-face rules, so Chromium shapes
 * Indic conjuncts correctly whatever fonts the machine has. Only the scripts a document
 * uses are embedded (plus Latin).
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);

const PACKAGES: Record<string, { pkg: string; subset: string; family: string }> = {
  Latn: { pkg: "@fontsource/noto-sans", subset: "latin", family: "Kissa Latn" },
  Deva: { pkg: "@fontsource/noto-sans-devanagari", subset: "devanagari", family: "Kissa Deva" },
  Taml: { pkg: "@fontsource/noto-sans-tamil", subset: "tamil", family: "Kissa Taml" },
  Telu: { pkg: "@fontsource/noto-sans-telugu", subset: "telugu", family: "Kissa Telu" },
  Knda: { pkg: "@fontsource/noto-sans-kannada", subset: "kannada", family: "Kissa Knda" },
  Mlym: { pkg: "@fontsource/noto-sans-malayalam", subset: "malayalam", family: "Kissa Mlym" },
  Beng: { pkg: "@fontsource/noto-sans-bengali", subset: "bengali", family: "Kissa Beng" },
  Gujr: { pkg: "@fontsource/noto-sans-gujarati", subset: "gujarati", family: "Kissa Gujr" },
  Guru: { pkg: "@fontsource/noto-sans-gurmukhi", subset: "gurmukhi", family: "Kissa Guru" },
  Orya: { pkg: "@fontsource/noto-sans-oriya", subset: "oriya", family: "Kissa Orya" },
};

const cache = new Map<string, string>();

function fontFile(script: string, weight: 400 | 700): string | null {
  const p = PACKAGES[script];
  if (!p) return null;
  const dir = path.join(path.dirname(require.resolve(`${p.pkg}/package.json`)), "files");
  const base = p.pkg.split("/")[1];
  return path.join(dir, `${base}-${p.subset}-${weight}-normal.woff2`);
}

/** @font-face CSS for the given scripts, and the font-family stack to use. */
export function fontCss(scripts: string[]): { css: string; family: string } {
  const wanted = ["Latn", ...scripts.filter((s) => s !== "Latn" && PACKAGES[s])];
  const rules: string[] = [];
  for (const sc of wanted) {
    for (const w of [400, 700] as const) {
      const key = `${sc}-${w}`;
      if (!cache.has(key)) {
        const f = fontFile(sc, w);
        try {
          cache.set(key, f ? readFileSync(f).toString("base64") : "");
        } catch {
          cache.set(key, "");
        }
      }
      const b64 = cache.get(key);
      if (b64) rules.push(`@font-face{font-family:"${PACKAGES[sc].family}";font-weight:${w};src:url(data:font/woff2;base64,${b64}) format("woff2");}`);
    }
  }
  // Script fonts first: their Latin glyphs are close to Noto Sans, so mixed lines stay even.
  const family = [...wanted.filter((s) => s !== "Latn").map((s) => `"${PACKAGES[s].family}"`), `"${PACKAGES.Latn.family}"`, "sans-serif"].join(",");
  return { css: rules.join("\n"), family };
}
