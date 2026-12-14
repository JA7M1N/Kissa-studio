// Runs once when the Next.js server boots. Validates env so a missing key crashes at boot.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { parseEnv } = await import("./lib/server/env-schema");
    try {
      parseEnv(process.env);
    } catch (err) {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    }
  }
}
