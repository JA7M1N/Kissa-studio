import { handler } from "@/lib/server/api";
import { handleSyncWebhook } from "@/lib/server/lipsync";

export const runtime = "nodejs";

/** sync.so generation webhook: signed, idempotent; splices once all segments finish. */
export const POST = handler(async (req) => {
  const raw = await req.text();
  return Response.json(await handleSyncWebhook(raw, req.headers));
});
