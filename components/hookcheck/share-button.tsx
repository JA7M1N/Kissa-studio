"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

export function ShareButton({ label, copied, text }: { label: string; copied: string; text: string }) {
  const [done, setDone] = useState(false);
  async function share() {
    const url = window.location.href.split("?")[0];
    if (navigator.share) {
      await navigator.share({ title: text, text, url }).catch(() => undefined);
      return;
    }
    await navigator.clipboard.writeText(`${text} ${url}`);
    setDone(true);
  }
  return <Button variant="outline" onClick={share}>{done ? copied : label}</Button>;
}
