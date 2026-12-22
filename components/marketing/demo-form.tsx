"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface DemoStrings {
  title: string;
  intro: string;
  name: string;
  email: string;
  phone: string;
  studio: string;
  role: string;
  platforms: string;
  platformsHint: string;
  volume: string;
  languages: string;
  submit: string;
  thanks: string;
  calendar: string;
  loading: string;
  errors: Record<"RATE_LIMITED" | "VALIDATION" | "INTERNAL" | "network", string>;
}

const LANGS = [
  ["hi", "हिन्दी"],
  ["hinglish", "Hinglish"],
  ["en-IN", "English"],
  ["ta", "தமிழ்"],
  ["te", "తెలుగు"],
  ["kn", "ಕನ್ನಡ"],
  ["bn", "বাংলা"],
  ["mr", "मराठी"],
  ["ml", "മലയാളം"],
  ["gu", "ગુજરાતી"],
  ["pa", "ਪੰਜਾਬੀ"],
  ["od", "ଓଡ଼ିଆ"],
] as const;

/** Demo request form. Strings come from the server so the landing page stays static. */
export function DemoForm({ locale, s }: { locale: "en" | "hi"; s: DemoStrings }) {
  const [state, setState] = useState<"idle" | "sending" | "done">("idle");
  const [error, setError] = useState<string | null>(null);

  async function submit(ev: React.FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const f = new FormData(ev.currentTarget);
    setState("sending");
    setError(null);
    try {
      const res = await fetch("/api/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: f.get("name"),
          email: f.get("email"),
          phone: f.get("phone") || undefined,
          studio: f.get("studio"),
          role: f.get("role"),
          platforms: String(f.get("platforms") ?? "").split(",").map((p) => p.trim()).filter(Boolean),
          monthly_series: f.get("monthly_series"),
          languages: f.getAll("languages"),
          locale,
          website: f.get("website") || undefined,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
        const code = body?.error?.code as keyof DemoStrings["errors"] | undefined;
        setError((code && s.errors[code]) || s.errors.INTERNAL);
        setState("idle");
        return;
      }
      setState("done");
    } catch {
      setError(s.errors.network);
      setState("idle");
    }
  }

  if (state === "done") return <p role="status" className="rounded-xl border bg-card p-6 font-medium">{s.thanks}</p>;
  return (
    <form onSubmit={submit} className="space-y-3 rounded-xl border bg-card p-6" aria-labelledby="demo-form-title">
      <h3 id="demo-form-title" className="text-lg font-semibold">{s.title}</h3>
      <p className="text-sm text-muted-foreground">{s.intro}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1"><Label htmlFor="d-name">{s.name}</Label><Input id="d-name" name="name" required maxLength={120} autoComplete="name" /></div>
        <div className="space-y-1"><Label htmlFor="d-email">{s.email}</Label><Input id="d-email" name="email" type="email" required maxLength={200} autoComplete="email" /></div>
        <div className="space-y-1"><Label htmlFor="d-phone">{s.phone}</Label><Input id="d-phone" name="phone" type="tel" maxLength={30} autoComplete="tel" /></div>
        <div className="space-y-1"><Label htmlFor="d-studio">{s.studio}</Label><Input id="d-studio" name="studio" required maxLength={160} autoComplete="organization" /></div>
        <div className="space-y-1"><Label htmlFor="d-role">{s.role}</Label><Input id="d-role" name="role" required maxLength={80} autoComplete="organization-title" /></div>
        <div className="space-y-1">
          <Label htmlFor="d-volume">{s.volume}</Label>
          <select id="d-volume" name="monthly_series" required className="h-9 w-full rounded-md border bg-transparent px-3 text-sm" defaultValue="2-5">
            {["1", "2-5", "6-15", "16+"].map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor="d-platforms">{s.platforms}</Label>
        <Input id="d-platforms" name="platforms" maxLength={300} aria-describedby="d-platforms-hint" />
        <p id="d-platforms-hint" className="text-xs text-muted-foreground">{s.platformsHint}</p>
      </div>
      <fieldset>
        <legend className="text-sm font-medium">{s.languages}</legend>
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
          {LANGS.map(([code, label]) => (
            <label key={code} className="flex items-center gap-1.5 text-sm">
              <input type="checkbox" name="languages" value={code} /> <span>{label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="hidden" aria-hidden>
        <label>Website<input name="website" tabIndex={-1} autoComplete="off" /></label>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" disabled={state === "sending"}>{state === "sending" ? s.loading : s.submit}</Button>
    </form>
  );
}
