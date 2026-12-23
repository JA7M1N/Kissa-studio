"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

export function RetryButton({ name, id }: { name: string; id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const res = await fetch("/api/admin/jobs/retry", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, id }) });
        setBusy(false);
        if (res.ok) {
          toast.success("Queued for retry");
          router.refresh();
        } else toast.error("Retry failed");
      }}
    >
      Retry
    </Button>
  );
}
