import "server-only";
import { parseEnv, type Env } from "./env-schema";

let cached: Env | undefined;

/** Validated environment. Throws a readable error listing every bad variable. */
export function env(): Env {
  if (!cached) cached = parseEnv(process.env);
  return cached;
}

export type { Env };
