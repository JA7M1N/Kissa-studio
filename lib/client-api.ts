"use client";
/** Small fetch helpers for client components. Errors carry the API's {error:{message}}. */
export async function apiFetch<T = unknown>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: init.body instanceof FormData ? init.headers : { "Content-Type": "application/json", ...init.headers },
  });
  if (res.status === 204) return null as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message ?? `Request failed (${res.status})`);
  return body as T;
}

export interface JobPoll {
  state: "created" | "retry" | "active" | "completed" | "cancelled" | "failed";
  progress: number | null;
  output: unknown;
  error: unknown;
}

/** Poll GET /api/jobs/:id until it finishes. Calls onUpdate on every poll. */
export async function pollJob(
  jobId: string,
  onUpdate: (j: JobPoll) => void,
  opts: { intervalMs?: number; signal?: AbortSignal } = {},
): Promise<JobPoll> {
  const interval = opts.intervalMs ?? 1500;
  for (;;) {
    if (opts.signal?.aborted) throw new Error("aborted");
    const j = await apiFetch<JobPoll>(`/api/jobs/${jobId}`);
    onUpdate(j);
    if (j.state === "completed" || j.state === "failed" || j.state === "cancelled") return j;
    await new Promise((r) => setTimeout(r, interval));
  }
}

export function jobErrorMessage(j: JobPoll): string {
  const e = j.error as { message?: string } | string | null;
  if (!e) return "The job failed";
  return typeof e === "string" ? e : (e.message ?? "The job failed");
}
