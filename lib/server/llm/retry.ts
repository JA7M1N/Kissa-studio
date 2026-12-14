import "server-only";

export const LLM_TIMEOUT_MS = 120_000;

export class ProviderHttpError extends Error {
  constructor(
    message: string,
    public readonly status: number | undefined,
    public readonly provider: string,
  ) {
    super(message);
    this.name = "ProviderHttpError";
  }
}

/** Status codes worth retrying: rate limits and server errors (and timeouts/network: undefined). */
export function isRetryable(status: number | undefined): boolean {
  return status === undefined || status === 408 || status === 409 || status === 429 || status >= 500;
}

export function backoffMs(attempt: number, base = 500, cap = 8_000, rand = Math.random): number {
  const exp = Math.min(cap, base * 2 ** attempt);
  return Math.round(exp / 2 + rand() * (exp / 2)); // "equal jitter"
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Run `fn` with up to `retries` extra attempts on retryable errors (exponential backoff + jitter).
 * `statusOf` extracts an HTTP status from a thrown error.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  opts: { retries?: number; statusOf: (err: unknown) => number | undefined; sleepFn?: (ms: number) => Promise<void> },
): Promise<T> {
  const retries = opts.retries ?? 2;
  const doSleep = opts.sleepFn ?? sleep;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const status = opts.statusOf(err);
      if (attempt >= retries || !isRetryable(status)) throw err;
      await doSleep(backoffMs(attempt));
    }
  }
}

/** Parse a JSON object out of model text (tolerates ```json fences and leading prose). */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fenced) return JSON.parse(fenced[1]);
    const start = trimmed.search(/[[{]/);
    const end = Math.max(trimmed.lastIndexOf("}"), trimmed.lastIndexOf("]"));
    if (start >= 0 && end > start) return JSON.parse(trimmed.slice(start, end + 1));
    throw new SyntaxError("No JSON found in model output");
  }
}
