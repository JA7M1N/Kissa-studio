import "server-only";

/**
 * Credit ledger stubs. Prompt 17 wires these to credit_ledger with Razorpay plans; until
 * then they only describe the charge. Both are idempotent on `ref` (one dub job = one charge).
 */
export interface CreditCharge {
  workspaceId: string;
  /** Finished minutes × languages, in milliseconds. */
  ms: number;
  reason: "dub" | "lipsync";
  ref: string;
}

export async function reserve(charge: CreditCharge): Promise<{ ok: true; reservation: string }> {
  return { ok: true, reservation: `${charge.reason}:${charge.ref}` };
}

export async function commit(_reservation: string, _actualMs: number): Promise<{ ok: true }> {
  return { ok: true };
}

export async function release(_reservation: string): Promise<{ ok: true }> {
  return { ok: true };
}
