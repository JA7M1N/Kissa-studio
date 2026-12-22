import { createHmac, timingSafeEqual } from "node:crypto";

const BASE = "https://api.sync.so";
type FetchFn = typeof fetch;

export type SyncStatus = "PENDING" | "PROCESSING" | "COMPLETED" | "NO_OP" | "FAILED" | "REJECTED";
export interface SyncGeneration {
  id: string;
  status: SyncStatus;
  outputUrl?: string | null;
  outputDuration?: number | null;
  error?: string | null;
  errorCode?: string | null;
}

export interface LipsyncProvider {
  submit(p: {
    videoUrl: string;
    audioUrl: string;
    model: string;
    webhookUrl?: string;
    idempotencyKey: string;
    outputFileName?: string;
  }): Promise<SyncGeneration>;
  get(id: string): Promise<SyncGeneration>;
}

export class SyncHttpError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "SyncHttpError";
  }
}

/**
 * sync.so (docs checked 2026-12-23): POST /v2/generate {model, input:[{type:'video',url},
 * {type:'audio',url}], options:{sync_mode}, webhookUrl, outputFileName}, header x-api-key,
 * optional Idempotency-Key; GET /v2/generate/{id}. Billing is on output frames.
 */
export function syncProvider(apiKey: string, fetchFn: FetchFn = fetch): LipsyncProvider {
  async function call(path: string, init: RequestInit) {
    const res = await fetchFn(`${BASE}${path}`, {
      ...init,
      headers: { "x-api-key": apiKey, "Content-Type": "application/json", ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok)
      throw new SyncHttpError(
        `sync.so ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`,
        res.status,
      );
    return (await res.json()) as SyncGeneration;
  }
  return {
    submit: (p) =>
      call("/v2/generate", {
        method: "POST",
        headers: {
          "Idempotency-Key": p.idempotencyKey.replace(/[^A-Za-z0-9._~-]/g, "-").slice(0, 128),
        },
        body: JSON.stringify({
          model: p.model,
          input: [
            { type: "video", url: p.videoUrl },
            { type: "audio", url: p.audioUrl },
          ],
          // the cut audio and video have the same length; cut_off bills the shorter one
          options: { sync_mode: "cut_off" },
          ...(p.webhookUrl ? { webhookUrl: p.webhookUrl } : {}),
          ...(p.outputFileName
            ? { outputFileName: p.outputFileName.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 200) }
            : {}),
        }),
      }),
    get: (id) => call(`/v2/generate/${encodeURIComponent(id)}`, { method: "GET" }),
  };
}

/**
 * Verify a Sync-Signature header ("t=<unix>,v1=<hex hmac>"): HMAC-SHA256 over "<t>.<raw body>"
 * with the webhook secret, timing-safe, and within `toleranceSec` of now.
 */
export function verifySyncSignature(
  header: string | null,
  rawBody: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
  toleranceSec = 600,
): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(
    header.split(",").map((kv) => {
      const i = kv.indexOf("=");
      return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()];
    }),
  );
  const t = Number(parts.t);
  if (!parts.v1 || !Number.isFinite(t) || Math.abs(nowSec - t) > toleranceSec) return false;
  const expected = createHmac("sha256", secret).update(`${parts.t}.${rawBody}`).digest("hex");
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(parts.v1, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function syncTerminal(s: SyncStatus): "completed" | "failed" | "rejected" | null {
  if (s === "COMPLETED" || s === "NO_OP") return "completed";
  if (s === "FAILED") return "failed";
  if (s === "REJECTED") return "rejected";
  return null;
}
