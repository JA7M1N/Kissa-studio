import {
  Noto_Sans,
  Noto_Sans_Bengali,
  Noto_Sans_Devanagari,
  Noto_Sans_Gujarati,
  Noto_Sans_Gurmukhi,
  Noto_Sans_Kannada,
  Noto_Sans_Malayalam,
  Noto_Sans_Oriya,
  Noto_Sans_Tamil,
  Noto_Sans_Telugu,
} from "next/font/google";

/**
 * Noto Sans for every Indic script we write in. Not preloaded: each loads when text needs it.
 * next/font needs literal options (no spreads), hence the repetition.
 */
export const notoLatin = Noto_Sans({ weight: ["400", "600"], display: "swap", preload: false, subsets: ["latin"], variable: "--font-noto-latn" });
export const notoDeva = Noto_Sans_Devanagari({ weight: ["400", "600"], display: "swap", preload: false, subsets: ["devanagari"], variable: "--font-noto-deva" });
export const notoTaml = Noto_Sans_Tamil({ weight: ["400", "600"], display: "swap", preload: false, subsets: ["tamil"], variable: "--font-noto-taml" });
export const notoTelu = Noto_Sans_Telugu({ weight: ["400", "600"], display: "swap", preload: false, subsets: ["telugu"], variable: "--font-noto-telu" });
export const notoKnda = Noto_Sans_Kannada({ weight: ["400", "600"], display: "swap", preload: false, subsets: ["kannada"], variable: "--font-noto-knda" });
export const notoMlym = Noto_Sans_Malayalam({ weight: ["400", "600"], display: "swap", preload: false, subsets: ["malayalam"], variable: "--font-noto-mlym" });
export const notoBeng = Noto_Sans_Bengali({ weight: ["400", "600"], display: "swap", preload: false, subsets: ["bengali"], variable: "--font-noto-beng" });
export const notoGujr = Noto_Sans_Gujarati({ weight: ["400", "600"], display: "swap", preload: false, subsets: ["gujarati"], variable: "--font-noto-gujr" });
export const notoGuru = Noto_Sans_Gurmukhi({ weight: ["400", "600"], display: "swap", preload: false, subsets: ["gurmukhi"], variable: "--font-noto-guru" });
export const notoOrya = Noto_Sans_Oriya({ weight: ["400", "600"], display: "swap", preload: false, subsets: ["oriya"], variable: "--font-noto-orya" });

export const indicFontVariables = [notoLatin, notoDeva, notoTaml, notoTelu, notoKnda, notoMlym, notoBeng, notoGujr, notoGuru, notoOrya]
  .map((f) => f.variable)
  .join(" ");
