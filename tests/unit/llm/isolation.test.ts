import { describe, expect, it } from "vitest";
import { execSync } from "node:child_process";

describe("vendor SDK isolation", () => {
  it("no vendor SDK is imported outside /lib/server/llm", () => {
    const out = execSync(
      `grep -rlE "from ['\\"](@anthropic-ai/sdk|openai|@google/genai)['\\"]" --include=*.ts --include=*.tsx app lib components worker db || true`,
      { encoding: "utf8" },
    );
    const offenders = out.split("\n").filter(Boolean).filter((f) => !f.startsWith("lib/server/llm/"));
    expect(offenders).toEqual([]);
  });
});
