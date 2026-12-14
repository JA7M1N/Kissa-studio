import { pingDb } from "@/lib/server/db";
import { pingQueue } from "@/lib/server/jobs";

export const dynamic = "force-dynamic";

export async function GET() {
  const [db, queue] = await Promise.all([pingDb(), pingQueue()]);
  const ok = db && queue;
  return Response.json({ ok, db, queue }, { status: ok ? 200 : 503 });
}
