import { describe, expect, it } from "vitest";
import { detectScript, graphemeCount, graphemes, isCodeMixed, nfc, ZWJ, ZWNJ } from "@/lib/text";

describe("nfc", () => {
  it("composes decomposed sequences", () => {
    // DEVANAGARI LETTER QA = KA + NUKTA; NFC keeps it decomposed per Unicode composition
    // exclusions, but a decomposed Latin é must compose.
    expect(nfc("é")).toBe("é");
  });
  it("preserves ZWJ and ZWNJ", () => {
    const s = `क्${ZWJ}ष र्${ZWNJ}य`;
    expect(nfc(s)).toContain(ZWJ);
    expect(nfc(s)).toContain(ZWNJ);
    expect(nfc(s).length).toBe(s.length);
  });
});

describe("graphemeCount", () => {
  it("counts Hindi conjuncts as user-perceived characters, not code units", () => {
    expect("क्षत्रिय".length).toBe(8);
    expect(graphemeCount("क्षत्रिय", "hi")).toBe(3);
    expect(graphemes("क्षत्रिय", "hi")).toEqual(["क्ष", "त्रि", "य"]);
  });
  it("counts Hindi with matras", () => {
    expect(graphemeCount("मेरा नाम", "hi")).toBe(5);
  });
  it("counts Tamil", () => {
    expect(graphemeCount("தமிழ்", "ta")).toBe(3);
  });
  it("counts Telugu", () => {
    expect(graphemeCount("తెలుగు", "te")).toBe(3);
  });
  it("keeps a ZWJ conjunct as one character", () => {
    expect(graphemeCount(`क्${ZWJ}ष`, "hi")).toBe(1);
  });
  it("counts emoji families as one", () => {
    expect(graphemeCount("👨‍👩‍👧")).toBe(1);
  });
});

describe("detectScript", () => {
  it("detects Devanagari", () => {
    expect(detectScript("मेरा नाम")).toBe("Deva");
    expect(detectScript("तुम्हें पता है? वो मेरा भाई है।")).toBe("Deva");
  });
  it("detects Tamil", () => expect(detectScript("நீ எங்கே போற?")).toBe("Taml"));
  it("detects Telugu", () => expect(detectScript("నువ్వు ఎక్కడికి వెళ్తున్నావ్?")).toBe("Telu"));
  it("detects Kannada, Malayalam, Bengali, Gujarati, Gurmukhi, Odia", () => {
    expect(detectScript("ನೀನು ಎಲ್ಲಿ")).toBe("Knda");
    expect(detectScript("നീ എവിടെ")).toBe("Mlym");
    expect(detectScript("তুমি কোথায়")).toBe("Beng");
    expect(detectScript("તું ક્યાં છે")).toBe("Gujr");
    expect(detectScript("ਤੂੰ ਕਿੱਥੇ")).toBe("Guru");
    expect(detectScript("ତୁମେ କେଉଁଠି")).toBe("Orya");
  });
  it("detects Latin", () => expect(detectScript("Main office ja raha hoon")).toBe("Latn"));
  it("detects mixed Devanagari + English", () => {
    expect(detectScript("Boss ने आज meeting cancel कर दी")).toBe("Mixed");
  });
  it("ignores punctuation, digits and danda", () => {
    expect(detectScript("१२३... मेरा!! 2026 ।")).toBe("Deva");
  });
});

describe("isCodeMixed", () => {
  it("flags Devanagari + Latin mix", () => expect(isCodeMixed("Boss ने आज meeting cancel कर दी")).toBe(true));
  it("flags Roman Hinglish", () => expect(isCodeMixed("Yaar, office mein boss ne meeting cancel kar di")).toBe(true));
  it("does not flag pure Hindi", () => expect(isCodeMixed("मेरा नाम मीरा है")).toBe(false));
  it("does not flag pure English", () => expect(isCodeMixed("The meeting is cancelled today")).toBe(false));
  it("does not flag pure Tamil", () => expect(isCodeMixed("நீ எங்கே போற?")).toBe(false));
});
