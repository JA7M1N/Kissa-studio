import "server-only";
import { auditLog } from "@/db/schema";
import { trackAudit } from "./analytics";
import type { DB } from "./db";
import { db as defaultDb } from "./db";

export interface AuditTarget {
  type: string;
  id: string;
}

export interface AuditInput {
  workspaceId: string | null;
  actorId: string | null;
  action: string;
  target?: AuditTarget;
  payload?: Record<string, unknown>;
}

type Executor = Pick<DB, "insert">;

/** Append an audit_log row. Pass the transaction as `tx` so the audit commits with the change. */
export async function audit(input: AuditInput, tx: Executor = defaultDb()) {
  await tx.insert(auditLog).values({
    workspace_id: input.workspaceId,
    actor_id: input.actorId,
    action: input.action,
    target_type: input.target?.type ?? null,
    target_id: input.target?.id ?? null,
    payload: input.payload ?? {},
  });
  // Product analytics for the actions that are also events (no payload text is sent).
  trackAudit(input);
}
