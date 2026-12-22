"use client";

import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Languages } from "lucide-react";
import { apiFetch } from "@/lib/client-api";
import { LOCALIZATION_TARGETS } from "@/lib/languages";
import { LANGUAGE_LABELS } from "@/lib/series-options";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type Loc = { id: string; target_language: string; status: string; total: number; approved: number; flagged: number };

/** Start a localization and jump to its review desk. */
export function LocalizePanel({ slug, seriesId, sourceLanguage, initial, canStart }: { slug: string; seriesId: string; sourceLanguage: string; initial: Loc[]; canStart: boolean }) {
  const [rows, setRows] = useState(initial);
  const options = LOCALIZATION_TARGETS.filter((l) => l !== sourceLanguage && !(sourceLanguage === "hinglish" && l === "hi") && !rows.some((r) => r.target_language === l));
  const [lang, setLang] = useState(options[0] ?? "");
  const [busy, setBusy] = useState(false);
  const base = `/api/w/${slug}/series/${seriesId}/localizations`;

  async function start() {
    setBusy(true);
    try {
      const out = await apiFetch<{ job_ids: string[] }>(base, { method: "POST", body: JSON.stringify({ target_language: lang }) });
      toast.success(`Translating ${out.job_ids.length} episode(s) into ${LANGUAGE_LABELS[lang] ?? lang}`);
      setRows((await apiFetch<{ localizations: Loc[] }>(base)).localizations);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't start");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Localization</CardTitle>
        <CardDescription>Approved episodes are translated with your glossary and character names locked, then reviewed line by line.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {rows.length > 0 && (
          <ul className="divide-y">
            {rows.map((r) => (
              <li key={r.id} className="flex items-center gap-3 py-1.5">
                <span className="w-28 font-medium">{LANGUAGE_LABELS[r.target_language] ?? r.target_language}</span>
                <span className="text-muted-foreground text-xs">
                  {r.approved}/{r.total} approved{r.flagged ? ` · ${r.flagged} flagged` : ""} · {r.status}
                </span>
                <Button asChild size="sm" variant="ghost" className="ml-auto">
                  <Link href={`/w/${slug}/series/${seriesId}/localize/${r.target_language}`}>Review</Link>
                </Button>
              </li>
            ))}
          </ul>
        )}
        {canStart && options.length > 0 && (
          <div className="flex items-center gap-2">
            <Select value={lang} onValueChange={setLang}>
              <SelectTrigger className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {options.map((l) => (
                  <SelectItem key={l} value={l}>
                    {LANGUAGE_LABELS[l] ?? l}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button disabled={busy || !lang} onClick={start}>
              <Languages className="mr-1 size-4" /> Localize
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
