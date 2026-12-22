"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ArrowLeft, Lock, LockOpen, Play, Sparkles } from "lucide-react";
import { apiFetch, jobErrorMessage, pollJob } from "@/lib/client-api";
import { LANGUAGE_LABELS } from "@/lib/series-options";
import type { VoiceAttributes, VoiceProfile } from "@/lib/schemas/voice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type Voice = {
  id: string;
  display_name: string;
  provider: string;
  attributes: VoiceAttributes;
  is_cloned: boolean;
  has_sample: boolean;
};
type Character = {
  id: string;
  name: string;
  name_native: string;
  main: boolean;
  profile: VoiceProfile | null;
  casting: { voice_id: string; locked: boolean } | null;
  suggestions: (Voice & { score: number })[];
  pick: string | null;
};

const describe = (a: Partial<VoiceAttributes>) =>
  [
    a.gender,
    a.age_band?.replace("_", " "),
    a.timbre,
    a.energy ? `energy ${a.energy}` : null,
    a.region && a.region !== "neutral" ? a.region : null,
  ]
    .filter(Boolean)
    .join(" · ");

/** Casting: 3 suggestions per character, play sample or the character's first line, choose, lock. */
export function CastingBoard(props: {
  slug: string;
  seriesId: string;
  language: string;
  title: string;
  voices: Voice[];
  initial: Character[];
  canCast: boolean;
}) {
  const [chars, setChars] = useState(props.initial);
  const [busy, setBusy] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const base = `/api/w/${props.slug}/series/${props.seriesId}/casting/${props.language}`;
  const missing = chars.filter((c) => !c.profile).length;

  async function reload() {
    setChars((await apiFetch<{ characters: Character[] }>(base)).characters);
  }

  function play(url: string) {
    audio.current?.pause();
    audio.current = new Audio(url);
    void audio.current.play();
  }

  async function playSample(voiceId: string) {
    try {
      play((await apiFetch<{ url: string }>(`/api/w/${props.slug}/voices/${voiceId}/sample`)).url);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "No sample");
    }
  }

  async function playLine(c: Character, voiceId: string) {
    setBusy(`${c.id}:${voiceId}`);
    try {
      const out = await apiFetch<{ url: string; text: string }>(base, {
        method: "PUT",
        body: JSON.stringify({ character_id: c.id, voice_id: voiceId }),
      });
      play(out.url);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Preview failed");
    } finally {
      setBusy(null);
    }
  }

  async function choose(c: Character, voiceId: string, locked: boolean) {
    try {
      await apiFetch(base, {
        method: "POST",
        body: JSON.stringify({ character_id: c.id, voice_id: voiceId, locked }),
      });
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't save");
    }
  }

  async function profile() {
    setBusy("profiles");
    try {
      const { job_id } = await apiFetch<{ job_id: string }>(`${base}/profiles`, { method: "POST" });
      const done = await pollJob(job_id, () => {}, { intervalMs: 2000 });
      if (done.state !== "completed") toast.error(jobErrorMessage(done));
      await reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't profile characters");
    } finally {
      setBusy(null);
    }
  }

  const voiceName = (id: string | null) =>
    props.voices.find((v) => v.id === id)?.display_name ?? "—";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild size="sm" variant="ghost">
          <Link href={`/w/${props.slug}/series/${props.seriesId}/localize/${props.language}`}>
            <ArrowLeft className="mr-1 size-4" /> Review
          </Link>
        </Button>
        <h1 className="text-lg font-semibold">
          {props.title}: casting ({LANGUAGE_LABELS[props.language] ?? props.language})
        </h1>
        {props.canCast && missing > 0 && (
          <Button size="sm" className="ml-auto" disabled={busy === "profiles"} onClick={profile}>
            <Sparkles className="mr-1 size-4" />{" "}
            {busy === "profiles" ? "Working…" : `Suggest voices for ${missing} character(s)`}
          </Button>
        )}
      </div>
      {props.voices.length === 0 && (
        <p className="text-muted-foreground text-sm">
          No voices are available for this language yet.
        </p>
      )}
      <div className="grid gap-3 md:grid-cols-2">
        {chars.map((c) => (
          <Card key={c.id}>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-base">
                {c.name}{" "}
                <span className="text-muted-foreground text-sm font-normal">{c.name_native}</span>
                {c.main && <Badge variant="secondary">main</Badge>}
                {c.casting?.locked && <Badge>locked</Badge>}
              </CardTitle>
              {c.profile && (
                <p className="text-muted-foreground text-xs">Wants: {describe(c.profile)}</p>
              )}
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <p>
                Cast: <strong>{voiceName(c.casting?.voice_id ?? null)}</strong>
                {c.casting && props.canCast && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => choose(c, c.casting!.voice_id, !c.casting!.locked)}
                    title={c.casting.locked ? "Unlock" : "Lock for every episode"}
                  >
                    {c.casting.locked ? (
                      <LockOpen className="size-3.5" />
                    ) : (
                      <Lock className="size-3.5" />
                    )}
                  </Button>
                )}
              </p>
              {!c.profile && <p className="text-muted-foreground text-xs">No voice profile yet.</p>}
              <ul className="divide-y">
                {c.suggestions.map((v) => (
                  <li key={v.id} className="flex items-center gap-2 py-1.5">
                    <div className="min-w-0 flex-1">
                      <div className="truncate">
                        {v.display_name} {v.is_cloned && <Badge variant="outline">cloned</Badge>}
                      </div>
                      <div className="text-muted-foreground text-xs">
                        {Math.round(v.score * 100)}% match · {describe(v.attributes) || "untagged"}
                      </div>
                    </div>
                    {v.has_sample && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => playSample(v.id)}
                        title="Play sample"
                      >
                        <Play className="size-3.5" />
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy === `${c.id}:${v.id}`}
                      onClick={() => playLine(c, v.id)}
                      title="Hear the character's first line"
                    >
                      {busy === `${c.id}:${v.id}` ? "…" : "Line"}
                    </Button>
                    {props.canCast && !c.casting?.locked && c.casting?.voice_id !== v.id && (
                      <Button size="sm" variant="outline" onClick={() => choose(c, v.id, false)}>
                        Choose
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
