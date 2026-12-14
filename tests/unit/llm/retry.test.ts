import { describe, expect, it, vi } from "vitest";
import { backoffMs, extractJson, isRetryable, withRetry } from "@/lib/server/llm/retry";

describe("retry", () => {
  it("retries 429/5xx twice then gives up", async () => {
    const fn = vi.fn().mockRejectedValue(Object.assign(new Error("rate"), { status: 429 }));
    const sleepFn = vi.fn().mockResolvedValue(undefined);
    await expect(withRetry(fn, { statusOf: (e) => (e as { status: number }).status, sleepFn })).rejects.toThrow("rate");
    expect(fn).toHaveBeenCalledTimes(3);
    expect(sleepFn).toHaveBeenCalledTimes(2);
  });
  it("does not retry 400", async () => {
    const fn = vi.fn().mockRejectedValue(Object.assign(new Error("bad"), { status: 400 }));
    await expect(withRetry(fn, { statusOf: (e) => (e as { status: number }).status, sleepFn: async () => {} })).rejects.toThrow();
    expect(fn).toHaveBeenCalledTimes(1);
  });
  it("classifies statuses", () => {
    expect(isRetryable(429)).toBe(true);
    expect(isRetryable(503)).toBe(true);
    expect(isRetryable(undefined)).toBe(true);
    expect(isRetryable(401)).toBe(false);
  });
  it("backs off exponentially with jitter within bounds", () => {
    expect(backoffMs(0, 500, 8000, () => 0)).toBe(250);
    expect(backoffMs(0, 500, 8000, () => 1)).toBe(500);
    expect(backoffMs(3, 500, 8000, () => 1)).toBe(4000);
    expect(backoffMs(10, 500, 8000, () => 1)).toBe(8000);
  });
  it("extracts JSON from fenced or chatty output", () => {
    expect(extractJson('```json\n{"ok":true}\n```')).toEqual({ ok: true });
    expect(extractJson('Sure! {"ok":true} Hope that helps')).toEqual({ ok: true });
  });
});
