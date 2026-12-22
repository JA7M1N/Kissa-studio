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

/** Parse multipart form data: JSON in field `meta`, one file in field `file`. */
export async function readMultipart(req: Request, opts: { fileRequired?: boolean; maxBytes?: number } = {}) {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new AppError("BAD_REQUEST", "Body must be multipart form data");
  }
  let meta: unknown = {};
  const rawMeta = form.get("meta");
  if (typeof rawMeta === "string") {
    try {
      meta = JSON.parse(rawMeta);
    } catch {
      throw new AppError("BAD_REQUEST", "Field 'meta' must be JSON");
    }
  }
  const f = form.get("file");
  let file: { body: Buffer; mime: string; filename: string } | null = null;
  if (f && typeof f !== "string") {
    if (opts.maxBytes && f.size > opts.maxBytes) throw new AppError("BAD_REQUEST", `File is over ${Math.round(opts.maxBytes / 1024 / 1024)} MB`);
    file = { body: Buffer.from(await f.arrayBuffer()), mime: f.type || "application/octet-stream", filename: f.name || "upload" };
  }
  if (opts.fileRequired && !file) throw new AppError("BAD_REQUEST", "Attach a file");
  return { meta, file };
}
