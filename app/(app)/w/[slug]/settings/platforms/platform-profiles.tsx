"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { PLATFORM_PRESETS, presetInput, type PlatformProfileInput, type PresetKey } from "@/lib/platform-presets";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type Row = { id: string; name: string; min: number; max: number; count: number; paywall: number };

export function PlatformProfiles({ slug, canEdit, profiles }: { slug: string; canEdit: boolean; profiles: Row[] }) {
  const t = useTranslations("profiles");
  const c = useTranslations("common");
  const e = useTranslations("errors");
  const router = useRouter();
  const [preset, setPreset] = useState<PresetKey | "custom">("standard");
  const [form, setForm] = useState<PlatformProfileInput>(presetInput("standard"));
  const [busy, setBusy] = useState(false);

  function pick(k: PresetKey | "custom") {
    setPreset(k);
    if (k !== "custom") setForm(presetInput(k));
    else setForm((f) => ({ ...f, name: "" }));
  }

  async function request(url: string, init: RequestInit) {
    setBusy(true);
    try {
      const res = await fetch(url, { ...init, headers: { "Content-Type": "application/json" } });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
        const code = body?.error?.code;
        toast.error(code === "VALIDATION" || code === "CONFLICT" ? (body?.error?.message ?? e(code)) : code && e.has(code) ? e(code) : e("INTERNAL"));
        return false;
      }
      router.refresh();
      return true;
    } catch {
      toast.error(e("network"));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const num = (k: keyof PlatformProfileInput) => (ev: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: Number(ev.target.value) }));

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>{t("title")}</CardTitle>
          <CardDescription>{profiles.length === 0 ? t("empty") : null}</CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="divide-y">
            {profiles.map((p) => (
              <li key={p.id} className="flex items-center gap-3 py-2">
                <div className="flex-1">
                  <p className="font-medium">{p.name}</p>
                  <p className="text-sm text-muted-foreground">
                    {t("summary", { min: p.min, max: p.max, count: p.count })} · {p.paywall ? t("paywallAt", { ep: p.paywall }) : t("paywallNone")}
                  </p>
                </div>
                {canEdit && (
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => request(`/api/w/${slug}/platform-profiles/${p.id}`, { method: "DELETE" })}>
                    {c("delete")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
      {canEdit && (
        <Card>
          <CardHeader>
            <CardTitle>{t("create")}</CardTitle>
            <CardDescription>{t("note")}</CardDescription>
          </CardHeader>
          <CardContent>
            <form
              className="space-y-4"
              onSubmit={async (ev) => {
                ev.preventDefault();
                if (await request(`/api/w/${slug}/platform-profiles`, { method: "POST", body: JSON.stringify(form) })) toast.success(form.name);
              }}
            >
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">{t("presets")}</legend>
                {[...PLATFORM_PRESETS.map((p) => p.key), "custom" as const].map((k) => (
                  <label key={k} className="flex items-center gap-2 text-sm">
                    <input type="radio" name="preset" value={k} checked={preset === k} onChange={() => pick(k)} />
                    {k === "custom" ? t("custom") : t(`preset.${k}`)}
                  </label>
                ))}
              </fieldset>
              <div className="space-y-1">
                <Label htmlFor="pp-name">{t("name")}</Label>
                <Input id="pp-name" required maxLength={80} value={form.name} onChange={(ev) => setForm((f) => ({ ...f, name: ev.target.value }))} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1"><Label htmlFor="pp-min">{t("secondsMin")}</Label><Input id="pp-min" type="number" min={15} max={300} value={form.episode_seconds_min} onChange={num("episode_seconds_min")} /></div>
                <div className="space-y-1"><Label htmlFor="pp-max">{t("secondsMax")}</Label><Input id="pp-max" type="number" min={15} max={300} value={form.episode_seconds_max} onChange={num("episode_seconds_max")} /></div>
                <div className="space-y-1"><Label htmlFor="pp-count">{t("episodeCount")}</Label><Input id="pp-count" type="number" min={1} max={200} value={form.episode_count} onChange={num("episode_count")} /></div>
                <div className="space-y-1">
                  <Label htmlFor="pp-pw">{t("paywall")}</Label>
                  <Input id="pp-pw" type="number" min={0} max={30} value={form.paywall_episode} onChange={num("paywall_episode")} aria-describedby="pp-pw-help" />
                  <p id="pp-pw-help" className="text-xs text-muted-foreground">{t("noPaywall")}</p>
                </div>
              </div>
              <Button type="submit" disabled={busy}>{busy ? c("loading") : t("create")}</Button>
            </form>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
