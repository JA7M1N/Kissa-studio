import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  estimateLipsync,
  suggestCloseUps,
  validateSegments,
  type LipsyncPricing,
} from "@/lib/lipsync/segments";
import { syncProvider, syncTerminal, verifySyncSignature } from "@/lib/server/lipsync/sync";
import { concatArgs, conformArgs, frameOf, pieceArgs } from "@/worker/lib/ffmpeg";

vi.mock("server-only", () => ({}));

const pricing: LipsyncPricing = {
  fps_assumed: 25,
  customer_per_second_paise: 1500,
  models: [{ model: "lipsync-2-pro", per_frame_usd: 0.00333 }],
};

describe("segments", () => {
  it("validates length, order, overlap and bounds", () => {
    expect(validateSegments([{ start_ms: 0, end_ms: 2000 }], 10_000)).toBeNull();
    expect(validateSegments([{ start_ms: 0, end_ms: 500 }], 10_000)).toMatch(
      /shorter than 1 second/,
    );
    expect(validateSegments([{ start_ms: 0, end_ms: 31_000 }], 60_000)).toMatch(/longer than 30/);
    expect(validateSegments([{ start_ms: 9000, end_ms: 12_000 }], 10_000)).toMatch(/past the end/);
    expect(
      validateSegments(
        [
          { start_ms: 3000, end_ms: 5000 },
          { start_ms: 1000, end_ms: 3500 },
        ],
        10_000,
      ),
    ).toMatch(/overlap/);
  });

  it("estimates cost from output frames (lipsync-2-pro, 25 fps)", () => {
    // 4 s + 2 s = 150 frames; 150 × $0.00333 × ₹88 = ₹43.96 → 4396 paise
    const e = estimateLipsync(
      [
        { start_ms: 0, end_ms: 4000 },
        { start_ms: 6000, end_ms: 8000 },
      ],
      "lipsync-2-pro",
      25,
      pricing,
      88,
    );
    expect(e).toEqual({ seconds: 6, frames: 150, vendor_paise: 4396, customer_paise: 9000 });
  });

  it("suggests close-ups from the shot list, merging neighbours", () => {
    const shots = [
      { framing: "WS", block_ids: ["a"] },
      { framing: "CU", block_ids: ["b"] },
      { framing: "MCU", block_ids: ["c"] },
      { framing: "ECU", block_ids: ["e"] },
    ];
    const timings = [
      { block_id: "a", start_ms: 0, end_ms: 2000 },
      { block_id: "b", start_ms: 2000, end_ms: 4000 },
      { block_id: "c", start_ms: 4100, end_ms: 6000 },
      { block_id: "e", start_ms: 9000, end_ms: 9300 },
    ];
    expect(suggestCloseUps(shots, timings, 10_000)).toEqual([
      { start_ms: 1900, end_ms: 6100 },
      { start_ms: 8900, end_ms: 9900 },
    ]);
  });
});

describe("ffmpeg splice builders", () => {
  const g = { fps: 25, width: 180, height: 320 };
  it("cuts by frame index and conforms to an exact frame count", () => {
    expect(frameOf(2040, 25)).toBe(51);
    expect(pieceArgs("in.mp4", "out.mp4", 25, 75, g).join(" ")).toContain(
      "trim=start_frame=25:end_frame=75,setpts=PTS-STARTPTS",
    );
    const c = conformArgs("r.mp4", "f.mp4", 50, g);
    expect(c.join(" ")).toContain("tpad=stop_mode=clone:stop=50");
    expect(c.slice(c.indexOf("-frames:v"), c.indexOf("-frames:v") + 2)).toEqual([
      "-frames:v",
      "50",
    ]);
    expect(concatArgs("l.txt", "o.mp4")).toEqual([
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      "l.txt",
      "-c",
      "copy",
      "o.mp4",
    ]);
  });
});

describe("sync.so adapter", () => {
  it("submits with model, inputs, cut_off and an idempotency key", async () => {
    const fetchFn = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      Response.json({ id: "gen_1", status: "PENDING" }),
    );
    const p = syncProvider("key", fetchFn as unknown as typeof fetch);
    const g = await p.submit({
      videoUrl: "https://v",
      audioUrl: "https://a",
      model: "lipsync-2-pro",
      idempotencyKey: "job-0",
      webhookUrl: "https://app/api/webhooks/sync",
    });
    expect(g.id).toBe("gen_1");
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe("https://api.sync.so/v2/generate");
    expect((init!.headers as Record<string, string>)["Idempotency-Key"]).toBe("job-0");
    expect((init!.headers as Record<string, string>)["x-api-key"]).toBe("key");
    expect(JSON.parse(init!.body as string)).toMatchObject({
      model: "lipsync-2-pro",
      options: { sync_mode: "cut_off" },
      input: [{ type: "video" }, { type: "audio" }],
    });
  });

  it("verifies Sync-Signature (HMAC of t.body) with a time window", () => {
    const body = '{"id":"gen_1","status":"COMPLETED"}';
    const t = 1_800_000_000;
    const v1 = createHmac("sha256", "whsec_x").update(`${t}.${body}`).digest("hex");
    expect(verifySyncSignature(`t=${t},v1=${v1}`, body, "whsec_x", t + 5)).toBe(true);
    expect(verifySyncSignature(`t=${t},v1=${v1}`, body + " ", "whsec_x", t + 5)).toBe(false);
    expect(verifySyncSignature(`t=${t},v1=${v1}`, body, "whsec_y", t + 5)).toBe(false);
    expect(verifySyncSignature(`t=${t},v1=${v1}`, body, "whsec_x", t + 3600)).toBe(false);
    expect(verifySyncSignature(null, body, "whsec_x", t)).toBe(false);
  });

  it("maps terminal statuses", () => {
    expect(syncTerminal("COMPLETED")).toBe("completed");
    expect(syncTerminal("NO_OP")).toBe("completed");
    expect(syncTerminal("FAILED")).toBe("failed");
    expect(syncTerminal("REJECTED")).toBe("rejected");
    expect(syncTerminal("PROCESSING")).toBeNull();
  });
});
