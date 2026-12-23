import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Which series the current work is for, so LLM and TTS cost rows carry series_id without
 * threading it through every call. The worker sets it from the job payload.
 */
export interface CostContext {
  seriesId?: string | null;
}

const store = new AsyncLocalStorage<CostContext>();

export function withCostContext<T>(ctx: CostContext, fn: () => T): T {
  return store.run({ ...store.getStore(), ...ctx }, fn);
}

export function currentSeriesId(): string | null {
  const id = store.getStore()?.seriesId;
  return id && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}
