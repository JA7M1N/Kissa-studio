"use client";

import { useCallback, useRef, useState } from "react";
import { DECLARATION_TEXT } from "@/lib/compliance";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * The exporter's AI-content declaration (India IT Rules 2026). `confirm()` resolves true only
 * after the box is ticked; the server records {user, text, time} in each file's manifest.
 */
export function useDeclaration() {
  const [open, setOpen] = useState(false);
  const [ticked, setTicked] = useState(false);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  const confirm = useCallback(() => {
    setTicked(false);
    setOpen(true);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const close = (ok: boolean) => {
    setOpen(false);
    resolver.current?.(ok);
    resolver.current = null;
  };

  const dialog = (
    <Dialog open={open} onOpenChange={(o) => !o && close(false)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>AI-generated content</DialogTitle>
          <DialogDescription>
            Files made here carry a visible AI label and provenance metadata. Please confirm before
            exporting.
          </DialogDescription>
        </DialogHeader>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={ticked}
            onChange={(e) => setTicked(e.target.checked)}
          />
          <span>{DECLARATION_TEXT}</span>
        </label>
        <DialogFooter>
          <Button variant="outline" onClick={() => close(false)}>
            Cancel
          </Button>
          <Button disabled={!ticked} onClick={() => close(true)}>
            Confirm and continue
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return { confirm, dialog };
}
