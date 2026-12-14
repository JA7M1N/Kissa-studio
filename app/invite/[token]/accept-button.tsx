"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export function AcceptInviteButton({ token }: { token: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function accept() {
    setBusy(true);
    const res = await fetch(`/api/invites/${token}/accept`, { method: "POST" });
    const body = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return toast.error(body?.error?.message ?? "Could not accept the invite");
    router.replace(`/w/${body.workspace.slug}`);
  }
  return (
    <Button className="w-full" onClick={accept} disabled={busy}>
      Accept invite
    </Button>
  );
}
