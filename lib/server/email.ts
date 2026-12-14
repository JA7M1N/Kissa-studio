import "server-only";
import { env } from "./env";
import { logger } from "./logger";

/** Send an invite email via Resend when RESEND_API_KEY is set. Returns false if not sent. */
export async function sendInviteEmail(opts: { to: string; workspaceName: string; link: string; role: string }) {
  const key = env().RESEND_API_KEY;
  if (!key) return false;
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: process.env.INVITE_FROM_EMAIL ?? "Kissa Studio <invites@kissa.studio>",
      to: [opts.to],
      subject: `You're invited to ${opts.workspaceName} on Kissa Studio`,
      text: `You've been invited to join ${opts.workspaceName} as ${opts.role}.\n\nAccept: ${opts.link}\n\nThis link expires in 7 days.`,
    }),
  });
  if (!res.ok) {
    logger.warn({ status: res.status }, "invite email failed");
    return false;
  }
  return true;
}
