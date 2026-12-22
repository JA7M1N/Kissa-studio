import { describe, expect, it, vi } from "vitest";
import {
  assetIdFromRef,
  DEFAULT_LABEL_TEXT,
  resolveLabel,
  slaDueAt,
  slaState,
  takedownInput,
} from "@/lib/compliance";
import {
  labelAss,
  verifyTags,
  videoFinalizeArgs,
  wavFinalizeArgs,
  type Provenance,
} from "@/worker/lib/finalize";

vi.mock("server-only", () => ({}));

const prov: Provenance = {
  kissa_ai_generated: true,
  kissa_ai_components: "dub",
  kissa_manifest_id: "m-1",
  kissa_workspace: "w-1",
  kissa_created_at: "2026-12-23T00:00:00.000Z",
  kissa_models: "tts:sarvam",
  kissa_consent_ids: "none",
  language: "ta",
};

describe("labels", () => {
  it("defaults to the bilingual dub label, top-left, whole duration", () => {
    expect(resolveLabel({}, ["dub"])).toEqual({
      text: DEFAULT_LABEL_TEXT.dub,
      position: "top-left",
      opacity: 0.85,
      duration_s: null,
      size_pct: 3.2,
      audio_disclosure: false,
    });
    expect(resolveLabel(null, ["dub", "lipsync"]).text).toBe(DEFAULT_LABEL_TEXT.lipsync);
  });

  it("takes the platform profile's label (string or object) and ignores bad values", () => {
    expect(resolveLabel({ label: "AI voice" }, ["dub"]).text).toBe("AI voice");
    expect(
      resolveLabel({ label: { position: "bottom-right", duration_s: 5 } }, ["dub"]),
    ).toMatchObject({ position: "bottom-right", duration_s: 5, text: DEFAULT_LABEL_TEXT.dub });
    expect(resolveLabel({ label: { position: "middle" } }, ["dub"]).position).toBe("top-left");
  });

  it("renders an ASS overlay in the 9:16 safe area for the right duration", () => {
    const ass = labelAss({ ...resolveLabel({}, ["dub"]), duration_s: 5 }, 1080, 1920, 90_000);
    expect(ass).toContain("PlayResX: 1080");
    expect(ass).toMatch(/Style: Label,Noto Sans,61,/);
    expect(ass).toMatch(/,7,65,65,154,1$/m); // top-left, 6% / 8% margins
    expect(ass).toContain(
      "Dialogue: 0,0:00:00.00,0:00:05.00,Label,,0,0,0,,AI-generated voice | AI आवाज़",
    );
  });
});

describe("metadata", () => {
  it("writes kissa_* tags with use_metadata_tags and burns the label", () => {
    const a = videoFinalizeArgs("in.mp4", "/tmp/x/label.ass", "out.mp4", prov).join(" ");
    expect(a).toContain("ass=filename='/tmp/x/label.ass'");
    expect(a).toContain("kissa_manifest_id=m-1");
    expect(a).toContain("+faststart+use_metadata_tags");
    expect(a).toContain("-c:a copy");
  });

  it("writes WAV ICMT + bext", () => {
    const a = wavFinalizeArgs("in.wav", "out.wav", prov);
    expect(a).toContain("-write_bext");
    expect(a.find((x) => x.startsWith("comment="))).toContain('"kissa_manifest_id":"m-1"');
  });

  it("verifies tags", () => {
    const tags = Object.fromEntries(Object.entries(prov).map(([k, v]) => [k, String(v)]));
    expect(verifyTags("video", tags, "m-1")).toBeNull();
    const { kissa_models: _drop, ...missing } = tags;
    expect(verifyTags("video", missing, "m-1")).toMatch(/kissa_models/);
    expect(verifyTags("audio", { comment: JSON.stringify(prov) }, "m-1")).toBeNull();
    expect(verifyTags("audio", {}, "m-1")).toMatch(/Missing/);
  });
});

describe("takedowns", () => {
  it("has a 2-hour SLA and escalates inside the last 30 minutes", () => {
    const rec = new Date("2026-12-23T10:00:00Z");
    const due = slaDueAt(rec);
    expect(due.toISOString()).toBe("2026-12-23T12:00:00.000Z");
    expect(slaState(due, new Date("2026-12-23T11:00:00Z"))).toEqual({
      minutes_left: 60,
      overdue: false,
      escalate: false,
    });
    expect(slaState(due, new Date("2026-12-23T11:31:00Z"))).toMatchObject({
      minutes_left: 29,
      escalate: true,
    });
    expect(slaState(due, new Date("2026-12-23T12:05:00Z"))).toMatchObject({
      overdue: true,
      escalate: true,
    });
  });

  it("validates reports and pulls asset ids from links", () => {
    const ok = {
      reason: "non_consensual_deepfake",
      name: "Asha",
      email: "a@example.com",
      asset_ref: "https://app/w/x/assets/0193f6e2-7a1b-7c2d-8e3f-123456789abc/download",
      declaration: true,
    };
    expect(takedownInput.parse(ok).reason).toBe("non_consensual_deepfake");
    expect(() => takedownInput.parse({ ...ok, declaration: false })).toThrow();
    expect(() => takedownInput.parse({ ...ok, asset_ref: "" })).toThrow(/link/);
    expect(assetIdFromRef(ok.asset_ref)).toBe("0193f6e2-7a1b-7c2d-8e3f-123456789abc");
    expect(assetIdFromRef("https://youtube.com/x")).toBeNull();
  });
});
