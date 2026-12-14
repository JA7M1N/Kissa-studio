import "server-only";
import { randomUUID } from "node:crypto";
import { logger } from "../log";

export { logger };

/** Child logger carrying a requestId (taken from x-request-id when present). */
export function requestLogger(req?: Request) {
  const requestId = req?.headers.get("x-request-id") ?? randomUUID();
  return logger.child({ requestId });
}
