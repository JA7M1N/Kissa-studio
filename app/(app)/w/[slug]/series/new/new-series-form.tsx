"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { apiFetch } from "@/lib/client-api";
import {
  CONTENT_RULES,
  CORE_LANGUAGES,
  DIALECTS,
  FORMALITY,
  GENERATIONS,
  LANGUAGE_LABELS,
  PROFANITY,
  REGIONAL_LANGUAGES,
  SETTINGS,
} from "@/lib/series-options";
import { GENRES, TREND_HINT, TROPES } from "@/lib/tropes";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Textarea } from "@/components/ui/textarea";

function Pick<T extends string>(props: { label: string; value: T; options: readonly T[]; onChange: (v: T) => void }) {
  return (
    <div className="space-y-1">
      <Label>{props.label}</Label>
      <Select value={props.value} onValueChange={(v) => props.onChange(v as T)}>
        <SelectTrigger className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {props.options.map((o) => (
            <SelectItem key={o} value={o}>
              {o}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function NewSeriesForm(props: {
  slug: string;
  regional: boolean;
  defaultLanguage: string;
  profiles: { id: string; label: string }[];
}) {
  const router = useRouter();
  const languages = props.regional ? [...CORE_LANGUAGES, ...REGIONAL_LANGUAGES] : [...CORE_LANGUAGES];
  const [title, setTitle] = useState("");
  const [concept, setConcept] = useState("");
  const [genre, setGenre] = useState<string>(GENRES[0].key);
  const [tropes, setTropes] = useState<string[]>([]);
  const [language, setLanguage] = useState<string>(
    (languages as string[]).includes(props.defaultLanguage) ? props.defaultLanguage : "hi",
  );
  const [scriptSystem, setScriptSystem] = useState<"Latn" | "Deva">("Latn");
  const [formality, setFormality] = useState<(typeof FORMALITY)[number]>("everyday");
  const [setting, setSetting] = useState<(typeof SETTINGS)[number]>("metro");
  const [generation, setGeneration] = useState<(typeof GENERATIONS)[number]>("millennial");
  const [codeMix, setCodeMix] = useState(30);
  const [profanity, setProfanity] = useState<(typeof PROFANITY)[number]>("none");
  const [dialect, setDialect] = useState<(typeof DIALECTS)[number]>("none");
  const [profile, setProfile] = useState<string>(props.profiles[0]?.id ?? "none");
  const [rules, setRules] = useState<string[]>(["brand_safe"]);
  const [adaptFrom, setAdaptFrom] = useState("");
  const [busy, setBusy] = useState(false);

  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiFetch<{ series: { id: string } }>(`/api/w/${props.slug}/series`, {
        method: "POST",
        body: JSON.stringify({
          title,
          concept,
          genre,
          tropes,
          language,
          script_system: language === "hinglish" ? scriptSystem : undefined,
          register: {
            formality,
            setting,
            generation,
            code_mix_pct: codeMix,
            profanity,
            dialect: language === "hi" ? dialect : "none",
          },
          platform_profile_id: profile === "none" ? null : profile,
          content_rules: rules,
          adapt_from: adaptFrom,
        }),
      });
      // Kick off the bible straight away; the bible page shows progress.
      await apiFetch(`/api/w/${props.slug}/series/${res.series.id}/bible/generate`, { method: "POST", body: "{}" }).catch(
        (err) => toast.error((err as Error).message),
      );
      router.push(`/w/${props.slug}/series/${res.series.id}/bible`);
    } catch (err) {
      toast.error((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-6">
      <h1 className="text-2xl font-semibold">New series</h1>
      <Card>
        <CardHeader>
          <CardTitle>Concept</CardTitle>
          <CardDescription>Write it in any language. A rough idea is enough.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="title">Title (optional)</Label>
            <Input id="title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="concept">Concept / logline</Label>
            <Textarea
              id="concept"
              rows={4}
              required
              value={concept}
              onChange={(e) => setConcept(e.target.value)}
              placeholder="Ek gareeb delivery boy ko pata chalta hai ki woh ek shaahi parivaar ka waaris hai"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="adapt">Adapt from format (optional)</Label>
            <Input
              id="adapt"
              value={adaptFrom}
              onChange={(e) => setAdaptFrom(e.target.value)}
              placeholder="e.g. Chinese CEO revenge drama"
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Genre and tropes</CardTitle>
          <CardDescription>{TREND_HINT}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1">
            <Label>Genre</Label>
            <Select value={genre} onValueChange={setGenre}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {GENRES.map((g) => (
                  <SelectItem key={g.key} value={g.key}>
                    {g.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {TROPES.map((t) => {
              const on = tropes.includes(t.key);
              return (
                <button
                  type="button"
                  key={t.key}
                  onClick={() => setTropes(toggle(tropes, t.key))}
                  className={`rounded-md border p-3 text-left text-sm transition ${on ? "border-primary bg-primary/5" : "hover:bg-muted"}`}
                >
                  <div className="font-medium">
                    {t.label_en} <span className="text-muted-foreground">· {t.label_hi}</span>
                  </div>
                  <div className="text-xs text-muted-foreground">{t.description}</div>
                  <div className="mt-1 text-xs italic">“{t.example_hook}”</div>
                </button>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Language and register</CardTitle>
          <CardDescription>
            Controls how characters actually talk. We always offer a colloquial pass and human review.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label>Language</Label>
            <Select value={language} onValueChange={setLanguage}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {languages.map((l) => (
                  <SelectItem key={l} value={l}>
                    {LANGUAGE_LABELS[l]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {language === "hinglish" && (
            <div className="space-y-1">
              <Label>Hinglish script</Label>
              <Select value={scriptSystem} onValueChange={(v) => setScriptSystem(v as "Latn" | "Deva")}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Latn">Roman (Latn)</SelectItem>
                  <SelectItem value="Deva">Devanagari (Deva)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
          <Pick label="Formality" value={formality} options={FORMALITY} onChange={setFormality} />
          <Pick label="Setting" value={setting} options={SETTINGS} onChange={setSetting} />
          <Pick label="Generation" value={generation} options={GENERATIONS} onChange={setGeneration} />
          <Pick label="Profanity" value={profanity} options={PROFANITY} onChange={setProfanity} />
          {language === "hi" && <Pick label="Dialect" value={dialect} options={DIALECTS} onChange={setDialect} />}
          <div className="space-y-2 sm:col-span-2">
            <Label>
              English code-mix <Badge variant="secondary">{codeMix}%</Badge>
            </Label>
            <Slider value={[codeMix]} min={0} max={100} step={5} onValueChange={(v) => setCodeMix(v[0])} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Platform and content rules</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1">
            <Label>Platform profile</Label>
            <Select value={profile} onValueChange={setProfile}>
              <SelectTrigger className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {props.profiles.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.label}
                  </SelectItem>
                ))}
                <SelectItem value="none">Default (60 eps · 60–120s · paywall ep 11)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {CONTENT_RULES.map((r) => (
              <label key={r.key} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={rules.includes(r.key)} onChange={() => setRules(toggle(rules, r.key))} />
                {r.label}
              </label>
            ))}
          </div>
        </CardContent>
      </Card>

      <Button type="submit" disabled={busy || concept.trim().length < 10}>
        {busy ? "Creating…" : "Create series and generate bible"}
      </Button>
    </form>
  );
}
