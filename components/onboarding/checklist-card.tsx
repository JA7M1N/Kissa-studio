"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { stepHref, type OnboardingStepKey } from "@/lib/onboarding";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export interface ChecklistView {
  steps: { key: OnboardingStepKey; done: boolean }[];
  done: number;
  total: number;
  complete: boolean;
  next: OnboardingStepKey | null;
  dismissed: boolean;
  sampleSeriesId: string | null;
  seriesId: string | null;
}

export function ChecklistCard({ slug, view, canEdit }: { slug: string; view: ChecklistView; canEdit: boolean }) {
  const t = useTranslations("onboarding");
  const c = useTranslations("common");
  const e = useTranslations("errors");
  const router = useRouter();
  const [busy, setBusy] = useState<"sample" | "dismiss" | null>(null);

  async function call(kind: "sample" | "dismiss", url: string, init: RequestInit) {
    setBusy(kind);
    try {
      const res = await fetch(url, { ...init, headers: { "Content-Type": "application/json" } });
      const body = (await res.json().catch(() => null)) as { series_id?: string; error?: { code: string; message: string } } | null;
      if (!res.ok) {
        const code = body?.error?.code;
        toast.error(code === "PLAN_LIMIT" ? (body?.error?.message ?? e(code)) : code && e.has(code) ? e(code) : e("INTERNAL"));
        return;
      }
      if (kind === "sample" && body?.series_id) router.push(`/w/${slug}/series/${body.series_id}/beats`);
      else router.refresh();
    } catch {
      toast.error(e("network"));
    } finally {
      setBusy(null);
    }
  }

  if (view.dismissed) {
    return (
      <Button variant="ghost" size="sm" disabled={!canEdit || !!busy} onClick={() => call("dismiss", `/api/w/${slug}/onboarding`, { method: "PATCH", body: JSON.stringify({ dismissed: false }) })}>
        {c("show")}: {t("title")} ({t("progress", { done: view.done, total: view.total })})
      </Button>
    );
  }

  const pct = Math.round((view.done / view.total) * 100);
  return (
    <Card data-testid="onboarding-card">
      <CardHeader>
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <CardTitle>{view.complete ? t("complete") : t("title")}</CardTitle>
            <CardDescription>{t("progress", { done: view.done, total: view.total })}</CardDescription>
          </div>
          {canEdit && (
            <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => call("dismiss", `/api/w/${slug}/onboarding`, { method: "PATCH", body: JSON.stringify({ dismissed: true }) })}>
              {c("dismiss")}
            </Button>
          )}
        </div>
        <div className="mt-2 h-2 rounded bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={view.total} aria-valuenow={view.done} aria-label={t("title")}>
          <div className="h-2 rounded bg-emerald-600 transition-all" style={{ width: `${pct}%` }} />
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <ol className="space-y-2">
          {view.steps.map((s) => (
            <li key={s.key} data-step={s.key} data-done={s.done} className="flex items-start gap-3">
              <span aria-hidden className={`mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border text-xs ${s.done ? "border-emerald-600 bg-emerald-600 text-white" : ""}`}>
                {s.done ? "✓" : ""}
              </span>
              <div className="flex-1">
                <Link href={stepHref(s.key, slug, view.seriesId)} className={`font-medium underline-offset-4 hover:underline ${s.done ? "text-muted-foreground line-through" : ""}`}>
                  {t(`steps.${s.key}.title`)}
                </Link>
                <span className="sr-only">{s.done ? " ✓" : ""}</span>
                {view.next === s.key && <p className="text-sm text-muted-foreground">{t(`steps.${s.key}.hint`)}</p>}
              </div>
              {view.next === s.key && (
                <Button asChild size="sm"><Link href={stepHref(s.key, slug, view.seriesId)}>{t("next")}</Link></Button>
              )}
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap items-center gap-3 border-t pt-4">
          {view.sampleSeriesId ? (
            <Button asChild variant="outline"><Link href={`/w/${slug}/series/${view.sampleSeriesId}/beats`}>{t("sampleLoaded")}</Link></Button>
          ) : (
            canEdit && (
              <Button variant="outline" disabled={!!busy} onClick={() => call("sample", `/api/w/${slug}/onboarding/sample`, { method: "POST" })}>
                {busy === "sample" ? c("loading") : t("loadSample")}
              </Button>
            )
          )}
          <span className="text-sm text-muted-foreground">{t("sampleHint")}</span>
        </div>
      </CardContent>
    </Card>
  );
}
