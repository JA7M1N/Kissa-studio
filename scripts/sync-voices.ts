/**
 * Pull vendor voice lists into the global voice library (voices.workspace_id null).
 * Usage: pnpm voices:sync [languages, default: hi,ta,te,en-IN,kn,bn,mr]
 * Tags are kept on re-sync; tag new voices at /admin/voices.
 */
import { db } from "@/lib/server/db";
import { ttsProviders } from "@/lib/server/tts";
import { syncVoices } from "@/lib/server/voices";

const languages = (process.argv[2] ?? "hi,ta,te,en-IN,kn,bn,mr").split(",").map((l) => l.trim()).filter(Boolean);
const providers = ttsProviders();
console.log(`Syncing ${Object.keys(providers).join(", ")} voices for ${languages.join(", ")}…`);
syncVoices(providers, languages, db())
  .then((r) => {
    console.log(`Seen ${r.seen} vendor voices, added ${r.added} new library rows.`);
    process.exit(0);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
