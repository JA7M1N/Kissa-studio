"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Share2 } from "lucide-react";
import { apiFetch } from "@/lib/client-api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

/** Head writers share approved episodes with a client through an expiring link. */
export function ReviewLinkDialog({ slug, seriesId, approved }: { slug: string; seriesId: string; approved: { id: string; number: number }[] }) {
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState(7);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [url, setUrl] = useState<string | null>(null);

  async function create() {
    try {
      const r = await apiFetch<{ url: string }>(`/api/w/${slug}/series/${seriesId}/review-links`, {
        method: "POST",
        body: JSON.stringify({ expires_in_days: days, episodes: [...picked] }),
      });
      setUrl(r.url);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not create the link");
    }
  }

  return (
    <>
      <Button variant="outline" disabled={approved.length === 0} onClick={() => (setOpen(true), setUrl(null), setPicked(new Set(approved.map((a) => a.id))))} title={approved.length ? undefined : "Approve episodes first"}>
        <Share2 className="mr-1 size-4" /> Client review link
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Share approved episodes for review</DialogTitle>
          </DialogHeader>
          {url ? (
            <div className="space-y-2 text-sm">
              <p>Copy this link now; it is shown only once.</p>
              <Input readOnly value={url} onFocus={(e) => e.target.select()} />
              <Button size="sm" onClick={() => navigator.clipboard.writeText(url).then(() => toast.success("Copied"))}>Copy</Button>
            </div>
          ) : (
            <div className="space-y-3 text-sm">
              <div className="flex flex-wrap gap-1">
                {approved.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    className={`rounded border px-2 py-0.5 ${picked.has(a.id) ? "bg-primary text-primary-foreground" : ""}`}
                    onClick={() => {
                      const n = new Set(picked);
                      if (n.has(a.id)) n.delete(a.id);
                      else n.add(a.id);
                      setPicked(n);
                    }}
                  >
                    Ep {a.number}
                  </button>
                ))}
              </div>
              <label className="flex items-center gap-2">
                Expires in
                <Input type="number" min={1} max={30} value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-20" /> days
              </label>
              <DialogFooter>
                <Button disabled={picked.size === 0 || days < 1 || days > 30} onClick={create}>Create link</Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
