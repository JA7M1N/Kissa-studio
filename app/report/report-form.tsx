"use client";

import { useState } from "react";
import { TAKEDOWN_DECLARATION, TAKEDOWN_REASON_LABELS, TAKEDOWN_REASONS } from "@/lib/compliance";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export function ReportForm() {
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const [due, setDue] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setState("sending");
    setError(null);
    const res = await fetch("/api/report", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        asset_ref: f.get("asset_ref") || undefined,
        description: f.get("description") || undefined,
        reason: f.get("reason"),
        name: f.get("name"),
        email: f.get("email"),
        evidence_url: f.get("evidence_url") || "",
        declaration: f.get("declaration") === "on",
        website: f.get("website") || undefined,
      }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      setState("idle");
      setError(j?.error?.message ?? "Something went wrong. Please try again.");
      return;
    }
    setDue(new Date(j.sla_due_at).toLocaleString());
    setState("sent");
  }

  if (state === "sent")
    return (
      <div className="rounded-md border p-4 text-sm">
        <p className="font-medium">Thank you. Your report was received.</p>
        <p className="mt-1 text-muted-foreground">
          We will act on it by {due}. We may email you for more details.
        </p>
      </div>
    );

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-1">
        <Label htmlFor="asset_ref">Link to the content</Label>
        <Input id="asset_ref" name="asset_ref" placeholder="https://…" />
      </div>
      <div className="space-y-1">
        <Label htmlFor="description">Or describe it (where you saw it, what it shows)</Label>
        <Textarea id="description" name="description" rows={3} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="reason">Reason</Label>
        <select
          id="reason"
          name="reason"
          required
          className="h-9 w-full rounded-md border bg-background px-2 text-sm"
          defaultValue="non_consensual_deepfake"
        >
          {TAKEDOWN_REASONS.map((r) => (
            <option key={r} value={r}>
              {TAKEDOWN_REASON_LABELS[r]}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="name">Your name</Label>
          <Input id="name" name="name" required minLength={2} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="email">Your email</Label>
          <Input id="email" name="email" type="email" required />
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor="evidence_url">Evidence link (optional)</Label>
        <Input id="evidence_url" name="evidence_url" type="url" />
      </div>
      <input
        type="text"
        name="website"
        tabIndex={-1}
        autoComplete="off"
        className="hidden"
        aria-hidden
      />
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="declaration" required className="mt-1" />
        <span>{TAKEDOWN_DECLARATION}</span>
      </label>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <Button type="submit" disabled={state === "sending"}>
        {state === "sending" ? "Sending…" : "Send report"}
      </Button>
    </form>
  );
}
