/** Enqueue a health.ping job and print its id. Usage: pnpm jobs:ping */
import { boss, enqueue } from "@/lib/server/jobs";
import { sql } from "@/lib/server/db";

async function main() {
  const id = await enqueue("health.ping", { note: "from scripts/enqueue-ping.ts" });
  console.log(id);
  await (await boss()).stop({ graceful: false });
  await sql().end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
