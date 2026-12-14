import { describe, expect, it } from "vitest";
import { DEFAULT_ROUTES, MODELS, resolveRoute } from "@/lib/server/llm/routing";
import { FEATURE_KEYS } from "@/lib/server/llm/types";

describe("resolveRoute", () => {
  it("has defaults for every feature", () => {
    for (const f of FEATURE_KEYS) expect(DEFAULT_ROUTES[f].length).toBeGreaterThan(0);
  });
  it("drafts with Claude first, falling back to OpenAI then Google", () => {
    expect(resolveRoute("script.draft", "hi", {}).map((r) => r.provider)).toEqual(["anthropic", "openai", "google"]);
    expect(resolveRoute("bible.premise", "hinglish", {})[0].model).toBe(MODELS.anthropic.best);
  });
  it("scores with a different family from the drafter", () => {
    expect(resolveRoute("beats.score", "hi", {})[0].provider).not.toBe("anthropic");
    expect(resolveRoute("eval.episode", "hi", {})[0].provider).toBe("openai");
  });
  it("uses Sarvam for the register pass only in South/East Indian languages", () => {
    expect(resolveRoute("script.register_pass", "ta", {}).map((r) => r.provider)).toEqual(["sarvam", "anthropic"]);
    expect(resolveRoute("script.register_pass", "hi", {}).map((r) => r.provider)).toEqual(["anthropic"]);
  });
  it("routes translation to Sarvam and continuity to Gemini", () => {
    expect(resolveRoute("loc.translate", "ta", {})[0].provider).toBe("sarvam");
    expect(resolveRoute("script.continuity", "hi", {})[0].provider).toBe("google");
  });
  it("applies workspace overrides", () => {
    const routes = resolveRoute("script.draft", "hi", {
      routing: { "script.draft": [{ provider: "google", model: "gemini-x" }] },
    });
    expect(routes).toEqual([{ provider: "google", model: "gemini-x" }]);
  });
  it("ignores invalid overrides", () => {
    const routes = resolveRoute("script.draft", "hi", {
      routing: { "script.draft": [{ provider: "nope", model: "x" }] },
    });
    expect(routes[0].provider).toBe("anthropic");
  });
  it("drops providers that are not configured", () => {
    const routes = resolveRoute("script.draft", "hi", {}, new Set(["google"] as const));
    expect(routes.map((r) => r.provider)).toEqual(["google"]);
  });
});
