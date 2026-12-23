"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export function RestoreButton({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const res = await fetch(`/api/admin/workspaces/${id}/restore`, { method: "POST" });
        setBusy(false);
        if (res.ok) {
          toast.success("Workspace restored");
          router.refresh();
        } else toast.error("Restore failed");
      }}
    >
      Restore workspace
    </Button>
  );
}
