import "server-only";
import { randomUUID } from "node:crypto";
import { toResponse } from "./errors";
import { logger } from "./logger";
import { AppError } from "./errors";

/** Wrap a route handler: consistent {error:{code,message}} responses and request logging. */
export function handler<C>(fn: (req: Request, ctx: C) => Promise<Response>) {
  return async (req: Request, ctx: C): Promise<Response> => {
    const requestId = req.headers.get("x-request-id") ?? randomUUID();
    try {
      const res = await fn(req, ctx);
      res.headers.set("x-request-id", requestId);
      return res;
    } catch (err) {
      if (!(err instanceof AppError)) logger.error({ err, requestId, url: req.url }, "unhandled API error");
      const res = toResponse(err);
      res.headers.set("x-request-id", requestId);
      return res;
    }
  };
}

export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new AppError("BAD_REQUEST", "Body must be JSON");
  }
}
