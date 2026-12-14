/** Trope cards for the series form (client-safe). Keys are stored on series.tropes. */
export const GENRES = [
  { key: "fantasy_action", label: "Fantasy / Action" },
  { key: "underdog_rise", label: "Underdog rise" },
  { key: "prodigy", label: "Prodigy" },
  { key: "family_bonds", label: "Family bonds" },
  { key: "revenge", label: "Revenge" },
  { key: "ceo_romance", label: "CEO romance" },
  { key: "couple_drama", label: "Couple drama" },
  { key: "mythological", label: "Mythological" },
] as const;
export type GenreKey = (typeof GENRES)[number]["key"];
export const GENRE_KEYS = GENRES.map((g) => g.key) as [GenreKey, ...GenreKey[]];

export function genreLabel(key: string | null | undefined): string {
  return GENRES.find((g) => g.key === key)?.label ?? key ?? "—";
}

export interface TropeCard {
  key: string;
  label_en: string;
  label_hi: string;
  genre: GenreKey;
  description: string;
  example_hook: string;
}

export const TROPES: readonly TropeCard[] = [
  {
    key: "hidden_powers",
    label_en: "Hidden powers",
    label_hi: "छुपी हुई शक्तियाँ",
    genre: "fantasy_action",
    description: "An ordinary, mocked hero secretly holds a power that the world will soon fear.",
    example_hook: "The goons laugh at the chaiwala — until the steel glass in his hand bends like paper.",
  },
  {
    key: "reincarnation",
    label_en: "Reincarnation",
    label_hi: "पुनर्जन्म",
    genre: "fantasy_action",
    description: "The hero wakes in the past (or a new body) remembering who betrayed them.",
    example_hook: "She died on her wedding night. She opens her eyes — it's the morning of her engagement.",
  },
  {
    key: "divine_weapon",
    label_en: "Divine weapon",
    label_hi: "दिव्य अस्त्र",
    genre: "fantasy_action",
    description: "A sacred weapon or relic chooses an unlikely bearer.",
    example_hook: "The temple trishul that nobody could lift for 500 years rises into a beggar boy's hand.",
  },
  {
    key: "underdog_rise",
    label_en: "Underdog rise",
    label_hi: "अंडरडॉग का उदय",
    genre: "underdog_rise",
    description: "Humiliated in public, the hero climbs back, one satisfying payback at a time.",
    example_hook: "Thrown out of the party for his torn shoes, he buys the hotel before the cake is cut.",
  },
  {
    key: "prodigy",
    label_en: "Prodigy",
    label_hi: "प्रतिभाशाली",
    genre: "prodigy",
    description: "A child or outsider genius solves what the experts cannot.",
    example_hook: "The surgeon freezes. The ward boy's 10-year-old daughter says: 'Uncle, wrong artery.'",
  },
  {
    key: "family_bonds",
    label_en: "Family bonds",
    label_hi: "पारिवारिक रिश्ते",
    genre: "family_bonds",
    description: "A family torn by money, property or pride fights its way back together.",
    example_hook: "Maa signs the house over to the elder son — and the younger one sees the forged signature.",
  },
  {
    key: "revenge",
    label_en: "Revenge",
    label_hi: "बदला",
    genre: "revenge",
    description: "The wronged hero returns, unrecognised, to dismantle those who destroyed them.",
    example_hook: "Five years after they burned her shop, a veiled woman buys the debt of every man who laughed.",
  },
  {
    key: "ceo_romance",
    label_en: "CEO romance",
    label_hi: "सीईओ रोमांस",
    genre: "ceo_romance",
    description: "A powerful, cold boss and an ordinary heroine clash, then fall.",
    example_hook: "She spills chai on the stranger's suit. In the board meeting, he is sitting in the chairman's seat.",
  },
  {
    key: "secret_identity",
    label_en: "Secret identity",
    label_hi: "गुप्त पहचान",
    genre: "underdog_rise",
    description: "The hero hides who they really are — heir, officer, billionaire — until the right moment.",
    example_hook: "The delivery boy is slapped at the gate. The black SUVs pull up and the guards bow to him.",
  },
  {
    key: "contract_marriage",
    label_en: "Contract marriage",
    label_hi: "कॉन्ट्रैक्ट मैरिज",
    genre: "ceo_romance",
    description: "Two strangers marry on paper for a deal; feelings break the contract.",
    example_hook: "'Six months. Separate rooms. No love.' She signs. He doesn't see the second page.",
  },
  {
    key: "couple_drama",
    label_en: "Couple drama",
    label_hi: "कपल ड्रामा",
    genre: "couple_drama",
    description: "Marriage under pressure: in-laws, betrayal, misunderstanding.",
    example_hook: "Karva Chauth night. She looks at the moon through the sieve — and sees her husband with her sister.",
  },
  {
    key: "mythological_twist",
    label_en: "Mythological twist",
    label_hi: "पौराणिक मोड़",
    genre: "mythological",
    description: "A modern story secretly retells or is guided by a myth.",
    example_hook: "Every girl who wore the haveli's anklets vanished on Amavasya. Tonight is Amavasya.",
  },
];

export const TROPE_KEYS = TROPES.map((t) => t.key);

export function tropeLabel(key: string): string {
  return TROPES.find((t) => t.key === key)?.label_en ?? key;
}

export const TREND_HINT =
  "Fantasy/Action grew from 4% to 28% of new Hindi releases in 2026; Couple Drama fell from 41% to 16% (ShareChat Trends & Tropes 2026).";
