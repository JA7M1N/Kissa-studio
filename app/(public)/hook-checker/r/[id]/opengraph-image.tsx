import { ImageResponse } from "next/og";
import { getHookResult } from "@/lib/server/public-tools";

export const alt = "Kissa Hook Checker result";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Share card (next/og is @vercel/og bundled with Next). English only: the default font has no Indic glyphs. */
export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const r = await getHookResult(id);
  const score = r?.overall ?? "?";
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: 72, background: "#0f0f12", color: "#fafafa" }}>
        <div style={{ fontSize: 32, opacity: 0.8 }}>Kissa Studio · Hook Checker</div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 72, fontWeight: 700, lineHeight: 1.1 }}>My hook scored {score}/10</div>
          <div style={{ fontSize: 40, marginTop: 12, opacity: 0.85 }}>on Kissa Hook Checker</div>
        </div>
        <div style={{ display: "flex", gap: 48, fontSize: 32 }}>
          {r && <div>Hook {r.hook}/10</div>}
          {r && <div>Cliffhanger {r.cliffhanger}/10</div>}
          <div style={{ marginLeft: "auto", opacity: 0.8 }}>Plan your whole series →</div>
        </div>
      </div>
    ),
    size,
  );
}
