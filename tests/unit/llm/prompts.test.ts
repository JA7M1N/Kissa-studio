import { describe, expect, it } from "vitest";
import { createPromptRegistry, parsePromptFile, renderTemplate } from "@/lib/server/llm/promptRegistry";

describe("prompt registry", () => {
  const reg = createPromptRegistry("prompts");

  it("finds the latest version", () => {
    expect(reg.versions("beats.score")).toEqual(["v1"]);
    expect(reg.load("beats.score").version).toBe("v1");
  });

  it("renders the beats.score prompt", () => {
    const p = reg.render("beats.score", { paywall_ep: 11, bible_summary: "Raju ek delivery boy hai…", beats_json: "[]" });
    expect(p.id).toBe("beats.score");
    expect(p.outputSchemaRef).toBe("beats.score");
    expect(p.system).toContain("Episode 11-1");
    expect(p.user).toContain("Raju ek delivery boy hai…");
    expect(p.system).not.toContain("{{");
  });

  it("throws on unknown placeholders", () => {
    expect(() => reg.render("beats.score", { paywall_ep: 11, bible_summary: "x" })).toThrow(/unknown placeholder.*beats_json/);
  });

  it("does not HTML-escape and keeps Indic text NFC", () => {
    expect(renderTemplate("{{a}}", { a: `"मीरा" & <राज>` }, "t")).toBe(`"मीरा" & <राज>`);
  });

  it("supports optional sections when the key is present", () => {
    const tpl = "Hi.{{#adapt_from}} Adapt {{adapt_from}}.{{/adapt_from}}";
    expect(renderTemplate(tpl, { adapt_from: "" }, "t")).toBe("Hi.");
    expect(renderTemplate(tpl, { adapt_from: "CEO drama" }, "t")).toBe("Hi. Adapt CEO drama.");
    expect(() => renderTemplate(tpl, {}, "t")).toThrow(/adapt_from/);
  });

  it("serialises object vars as JSON", () => {
    expect(renderTemplate("{{x}}", { x: { a: 1 } }, "t")).toBe('{"a":1}');
  });

  it("rejects files without front-matter or USER section", () => {
    expect(() => parsePromptFile("SYSTEM:\nx\nUSER:\ny")).toThrow(/front-matter/);
    expect(() => parsePromptFile("---\nid: a\nversion: v1\n---\nSYSTEM:\nx")).toThrow(/USER/);
  });

  it("unknown feature throws PROMPT_NOT_FOUND", () => {
    expect(() => reg.load("nope.nope")).toThrow(/No prompt/);
  });
});
