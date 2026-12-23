// Ships pino lines to Axiom or Better Stack in batches. Optional: without env it does nothing.
import { Writable } from "node:stream";

export interface ShipTarget {
  url: string;
  token: string;
}

export function shipTarget(env: Record<string, string | undefined> = process.env): ShipTarget | null {
  if (env.AXIOM_TOKEN && env.AXIOM_DATASET)
    return { url: `https://api.axiom.co/v1/datasets/${encodeURIComponent(env.AXIOM_DATASET)}/ingest`, token: env.AXIOM_TOKEN };
  if (env.BETTERSTACK_SOURCE_TOKEN) {
    const host = (env.BETTERSTACK_INGEST_HOST || "in.logs.betterstack.com").replace(/^https?:\/\//, "").replace(/\/$/, "");
    return { url: `https://${host}`, token: env.BETTERSTACK_SOURCE_TOKEN };
  }
  return null;
}

/** A writable for pino.multistream. Buffers JSON lines and POSTs them as an array. */
export function logShipper(target: ShipTarget, opts: { maxBatch?: number; intervalMs?: number; fetchImpl?: typeof fetch } = {}) {
  const maxBatch = opts.maxBatch ?? 100;
  const doFetch = opts.fetchImpl ?? fetch;
  let buf: unknown[] = [];
  async function flush() {
    if (!buf.length) return;
    const batch = buf;
    buf = [];
    try {
      await doFetch(target.url, {
        method: "POST",
        headers: { Authorization: `Bearer ${target.token}`, "Content-Type": "application/json" },
        body: JSON.stringify(batch),
      });
    } catch {
      // Logging must never take the app down; drop the batch.
    }
  }
  const timer = setInterval(() => void flush(), opts.intervalMs ?? 5000);
  timer.unref?.();
  const stream = new Writable({
    write(chunk, _enc, cb) {
      for (const line of String(chunk).split("\n")) {
        if (!line.trim()) continue;
        try {
          const o = JSON.parse(line) as Record<string, unknown>;
          // Both services index a timestamp field; pino's `time` is epoch ms.
          buf.push({ ...o, _time: typeof o.time === "number" ? new Date(o.time).toISOString() : undefined, dt: typeof o.time === "number" ? new Date(o.time).toISOString() : undefined });
        } catch {
          buf.push({ message: line });
        }
      }
      if (buf.length >= maxBatch) void flush();
      cb();
    },
    final(cb) {
      clearInterval(timer);
      void flush().then(() => cb());
    },
  });
  return Object.assign(stream, { flush });
}
