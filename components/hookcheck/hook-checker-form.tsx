"use client";

import Script from "next/script";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { HOOKCHECK_LANGUAGES, HOOKCHECK_MAX_GRAPHEMES, languageLabel } from "@/lib/hookcheck";
import { graphemes } from "@/lib/text";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export function HookCheckerForm({ siteKey }: { siteKey?: string }) {
  const t = useTranslations("hookChecker");
  const e = useTranslations("errors");
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const count = useMemo(() => graphemes(text).length, [text]);
  const over = count > HOOKCHECK_MAX_GRAPHEMES;

  async function submit(ev: React.FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const f = new FormData(ev.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/hook-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          language: f.get("language"),
          episode_number: Number(f.get("episode_number")),
          paywall_episode: Number(f.get("paywall_episode")),
          turnstile_token: (f.get("cf-turnstile-response") as string | null) || undefined,
        }),
      });
      const body = (await res.json().catch(() => null)) as { id?: string; remaining?: number; error?: { code: string; message: string } } | null;
      if (!res.ok || !body?.id) {
        const code = body?.error?.code;
        // Rate-limit and validation messages from the server are specific; others use the localized text.
        setError(code === "RATE_LIMITED" || code === "VALIDATION" ? (body?.error?.message ?? e(code)) : code && e.has(code) ? e(code) : e("INTERNAL"));
        (window as unknown as { turnstile?: { reset: () => void } }).turnstile?.reset();
        return;
      }
      router.push(`/hook-checker/r/${body.id}?left=${body.remaining ?? ""}`);
    } catch {
      setError(e("network"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form ref={formRef} onSubmit={submit} className="mt-6 space-y-4">
      {siteKey && <Script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer />}
      <div className="space-y-1">
        <Label htmlFor="hc-text">{t("script")}</Label>
        <Textarea
          id="hc-text"
          className="script-text min-h-72"
          placeholder={t("scriptPlaceholder")}
          value={text}
          onChange={(ev) => setText(ev.target.value)}
          aria-describedby="hc-count"
          aria-invalid={over}
          required
        />
        <p id="hc-count" className={`text-right text-xs ${over ? "text-destructive" : "text-muted-foreground"}`}>
          {t("count", { n: count.toLocaleString("en-IN"), max: HOOKCHECK_MAX_GRAPHEMES.toLocaleString("en-IN") })}
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="space-y-1">
          <Label htmlFor="hc-lang">{t("language")}</Label>
          <select id="hc-lang" name="language" defaultValue="hinglish" className="h-9 w-full rounded-md border bg-transparent px-3 text-sm">
            {HOOKCHECK_LANGUAGES.map((l) => <option key={l} value={l}>{languageLabel(l)}</option>)}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="hc-ep">{t("episode")}</Label>
          <Input id="hc-ep" name="episode_number" type="number" min={1} max={200} defaultValue={1} required />
        </div>
        <div className="space-y-1">
          <Label htmlFor="hc-pw">{t("paywall")}</Label>
          <Input id="hc-pw" name="paywall_episode" type="number" min={0} max={30} defaultValue={11} required aria-describedby="hc-pw-help" />
          <p id="hc-pw-help" className="text-xs text-muted-foreground">{t("paywallHelp")}</p>
        </div>
      </div>
      {siteKey && <div className="cf-turnstile" data-sitekey={siteKey} />}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" size="lg" disabled={busy || over || count === 0}>{busy ? "…" : t("submit")}</Button>
    </form>
  );
}
