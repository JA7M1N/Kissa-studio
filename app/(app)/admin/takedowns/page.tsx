import { notFound, redirect } from "next/navigation";
import { getSession, isPlatformAdmin } from "@/lib/server/authz";
import { listTakedowns } from "@/lib/server/compliance";
import { TakedownDesk } from "./takedown-desk";

export const dynamic = "force-dynamic";

/** Platform staff: takedown requests by SLA, disable an asset in one click. */
export default async function TakedownsPage() {
  const session = await getSession();
  if (!session) redirect("/login?next=/admin/takedowns");
  if (!isPlatformAdmin(session.user.email)) notFound();
  return <TakedownDesk initial={JSON.parse(JSON.stringify(await listTakedowns()))} />;
}
