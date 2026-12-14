"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Lock, LockOpen, RefreshCw, Pencil, AlertTriangle } from "lucide-react";
import { apiFetch, jobErrorMessage, pollJob } from "@/lib/client-api";
import {
  BIBLE_CHAIN,
  BIBLE_SECTION_KEYS,
  SECTION_LABELS,
  SECTION_SCHEMAS,
  type BibleSectionKey,
  type BibleSections,
  type ConsistencyIssue,
} from "@/lib/schemas/bible";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";

type State = { sections: BibleSections; locked: string[]; version: number };

const ACTIVE_KEY = (id: string) => `kissa.bible.job.${id}`;

export function BibleEditor(props: { slug: string; seriesId: string; canEdit: boolean; initial: State }) {
  const base = `/api/w/${props.slug}/series/${props.seriesId}/bible`;
  const [state, setState] = useState<State>(props.initial);
  const [job, setJob] = useState<{ id: string; steps: string[]; progress: number } | null>(null);
  const [editing, setEditing] = useState<BibleSectionKey | null>(null);
  const [draft, setDraft] = useState("");
  const [instr, setInstr] = useState<Partial<Record<BibleSectionKey, string>>>({});

  const reload = useCallback(async () => {
    const { bible } = await apiFetch<{ bible: { sections: BibleSections; locked_sections: string[]; version: number } }>(base);
    setState({ sections: bible.sections, locked: bible.locked_sections, version: bible.version });
  }, [base]);

  const follow = useCallback(
    async (id: string, steps: string[]) => {
      sessionStorage.setItem(ACTIVE_KEY(props.seriesId), JSON.stringify({ id, steps }));
      setJob({ id, steps, progress: 0 });
      try {
        const done = await pollJob(id, (j) => {
          setJob({ id, steps, progress: j.progress ?? 0 });
          void reload();
        });
        if (done.state === "completed") toast.success("Bible updated");
        else toast.error(jobErrorMessage(done));
      } catch (e) {
        toast.error((e as Error).message);
      } finally {
        sessionStorage.removeItem(ACTIVE_KEY(props.seriesId));
        setJob(null);
        await reload();
      }
    },
    [props.seriesId, reload],
  );

  useEffect(() => {
    const saved = sessionStorage.getItem(ACTIVE_KEY(props.seriesId));
    if (saved) {
      const { id, steps } = JSON.parse(saved) as { id: string; steps: string[] };
      void follow(id, steps);
    } else if (!props.initial.sections.premise) {
      // A brand-new series: the create form enqueued the chain; poll until the premise lands.
      const t = setInterval(() => void reload(), 3000);
      return () => clearInterval(t);
    }
  }, [follow, props.initial.sections.premise, props.seriesId, reload]);

  async function generateAll() {
    try {
      const { job_id } = await apiFetch<{ job_id: string }>(`${base}/generate`, { method: "POST", body: "{}" });
      void follow(job_id, BIBLE_CHAIN.filter((s) => s === "consistency" || !state.locked.includes(s)));
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function regenerate(key: BibleSectionKey, instructions?: string) {
    try {
      const { job_id } = await apiFetch<{ job_id: string }>(`${base}/section/${key}/regenerate`, {
        method: "POST",
        body: JSON.stringify({ instructions: instructions || undefined }),
      });
      void follow(job_id, [key, "consistency"]);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function patch(body: Record<string, unknown>, ok: string) {
    try {
      const { bible } = await apiFetch<{ bible: { sections: BibleSections; locked_sections: string[]; version: number } }>(base, {
        method: "PATCH",
        body: JSON.stringify({ ...body, version: state.version }),
      });
      setState({ sections: bible.sections, locked: bible.locked_sections, version: bible.version });
      toast.success(ok);
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    }
  }

  function toggleLock(key: BibleSectionKey) {
    const locked = state.locked.includes(key) ? state.locked.filter((k) => k !== key) : [...state.locked, key];
    void patch({ sections: {}, locked_sections: locked }, locked.includes(key) ? "Section locked" : "Section unlocked");
  }

  function startEdit(key: BibleSectionKey) {
    setEditing(key);
    setDraft(JSON.stringify(state.sections[key] ?? null, null, 2));
  }

  async function saveEdit(key: BibleSectionKey) {
    let value: unknown;
    try {
      value = JSON.parse(draft);
    } catch {
      toast.error("That is not valid JSON");
      return;
    }
    const check = SECTION_SCHEMAS[key].safeParse(value);
    if (!check.success) {
      toast.error(`Check the fields: ${check.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
      return;
    }
    if (await patch({ sections: { [key]: check.data } }, "Saved")) setEditing(null);
  }

  const running = (step: string) => {
    if (!job) return false;
    const idx = Math.min(job.steps.length - 1, Math.floor((job.progress / 100) * job.steps.length));
    return job.steps[idx] === step;
  };
  const queued = (step: string) => !!job && job.steps.includes(step) && !running(step);

  const issues = state.sections.consistency?.issues ?? [];

  return (
    <div className="space-y-4">
      {props.canEdit && (
        <div className="flex items-center gap-3">
          <Button onClick={generateAll} disabled={!!job}>
            <RefreshCw className={job ? "animate-spin" : ""} />
            {state.sections.premise ? "Regenerate unlocked sections" : "Generate bible"}
          </Button>
          {job && <span className="text-sm text-muted-foreground">Working… {Math.round(job.progress)}%</span>}
          <span className="ml-auto text-xs text-muted-foreground">Version {state.version}</span>
        </div>
      )}

      {issues.length > 0 && (
        <Card className="border-amber-400">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-amber-700">
              <AlertTriangle className="size-4" /> {issues.length} consistency issue{issues.length > 1 ? "s" : ""}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {issues.map((i: ConsistencyIssue, n: number) => (
              <div key={n} className="flex items-start gap-3 text-sm">
                <Badge variant={i.severity === "high" ? "destructive" : "secondary"}>{SECTION_LABELS[i.section]}</Badge>
                <div className="flex-1">
                  <div>{i.description}</div>
                  <div className="text-muted-foreground">Fix: {i.fix_suggestion}</div>
                </div>
                {props.canEdit && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!!job || state.locked.includes(i.section)}
                    title={state.locked.includes(i.section) ? "Unlock the section to apply" : undefined}
                    onClick={() => regenerate(i.section, i.fix_suggestion)}
                  >
                    Apply fix
                  </Button>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {state.sections.adaptation_notes && (
        <Card>
          <CardHeader>
            <CardTitle>Adaptation notes · {state.sections.adaptation_notes.source_format}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {state.sections.adaptation_notes.changes.map((c, i) => (
                <li key={i}>{c}</li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {BIBLE_SECTION_KEYS.map((key) => {
        const locked = state.locked.includes(key);
        const value = state.sections[key];
        return (
          <Card key={key}>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                {SECTION_LABELS[key]}
                {locked && <Badge variant="secondary">Locked</Badge>}
                {running(key) && <Badge>Generating…</Badge>}
                {queued(key) && <Badge variant="outline">Queued</Badge>}
              </CardTitle>
              {props.canEdit && (
                <CardAction className="flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => toggleLock(key)} disabled={!!job} title={locked ? "Unlock" : "Lock"}>
                    {locked ? <Lock /> : <LockOpen />}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => startEdit(key)} disabled={locked || !!job} title="Edit">
                    <Pencil />
                  </Button>
                </CardAction>
              )}
            </CardHeader>
            <CardContent className="space-y-3">
              {editing === key ? (
                <div className="space-y-2">
                  <Textarea className="font-mono text-xs" rows={18} value={draft} onChange={(e) => setDraft(e.target.value)} />
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => saveEdit(key)}>
                      Save
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setEditing(null)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : value ? (
                <SectionView sectionKey={key} sections={state.sections} />
              ) : (
                <p className="text-sm text-muted-foreground">Not generated yet.</p>
              )}
              {props.canEdit && !locked && editing !== key && (
                <div className="flex gap-2">
                  <Textarea
                    rows={1}
                    placeholder="Optional instruction, e.g. make the antagonist her own sister"
                    value={instr[key] ?? ""}
                    onChange={(e) => setInstr({ ...instr, [key]: e.target.value })}
                  />
                  <Button size="sm" variant="outline" disabled={!!job} onClick={() => regenerate(key, instr[key])}>
                    <RefreshCw /> Regenerate
                  </Button>
                </div>
              )}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

function SectionView({ sectionKey, sections }: { sectionKey: BibleSectionKey; sections: BibleSections }) {
  switch (sectionKey) {
    case "premise": {
      const p = sections.premise!;
      return (
        <div className="space-y-2 text-sm">
          <ol className="list-decimal space-y-1 pl-5">
            {p.logline_options.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ol>
          <p>{p.premise}</p>
          <p>
            <span className="font-medium">Series hook:</span> {p.hook_of_series}
          </p>
          <p>
            <span className="font-medium">Tone:</span> {p.tone}
          </p>
        </div>
      );
    }
    case "characters":
      return (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name (native)</TableHead>
              <TableHead>Name (roman)</TableHead>
              <TableHead>Archetype</TableHead>
              <TableHead>Age</TableHead>
              <TableHead>Want / need</TableHead>
              <TableHead>Secret</TableHead>
              <TableHead>Speech style</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sections.characters!.map((c, i) => (
              <TableRow key={i} className="align-top">
                <TableCell className="font-medium">{c.name_native}</TableCell>
                <TableCell>{c.name_roman}</TableCell>
                <TableCell className="whitespace-normal">{c.archetype}</TableCell>
                <TableCell>
                  {c.age} · {c.gender}
                </TableCell>
                <TableCell className="whitespace-normal">
                  {c.want}
                  <div className="text-muted-foreground">{c.need}</div>
                </TableCell>
                <TableCell className="whitespace-normal">{c.secret}</TableCell>
                <TableCell className="whitespace-normal">
                  {c.speech_style}
                  {c.catchphrase && <div className="italic">“{c.catchphrase}”</div>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      );
    case "world_arc": {
      const w = sections.world_arc!;
      return (
        <div className="space-y-3 text-sm">
          <ul className="list-disc pl-5">
            {w.world_rules.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
          {w.acts.map((a) => (
            <p key={a.act}>
              <span className="font-medium">
                Act {a.act} (eps {a.episode_range_hint}):
              </span>{" "}
              {a.summary}
            </p>
          ))}
          <p>
            <span className="font-medium">Midpoint reversal:</span> {w.midpoint_reversal}
          </p>
          <p>
            <span className="font-medium">Finale:</span> {w.finale}
          </p>
        </div>
      );
    }
    case "twists":
      return (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>#</TableHead>
              <TableHead>Ep</TableHead>
              <TableHead>Twist</TableHead>
              <TableHead>Setup needed</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sections.twists!.map((t) => (
              <TableRow key={t.id} className="align-top">
                <TableCell>{t.id}</TableCell>
                <TableCell>{t.reveal_episode_hint}</TableCell>
                <TableCell className="whitespace-normal">{t.description}</TableCell>
                <TableCell className="whitespace-normal">{t.setup_needed}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      );
    case "glossary":
      return (
        <div className="flex flex-wrap gap-2">
          {sections.glossary!.map((g, i) => (
            <Badge key={i} variant={g.do_not_translate ? "default" : "secondary"} title={g.kind}>
              {g.term_native}
              {g.term_roman ? ` · ${g.term_roman}` : ""}
            </Badge>
          ))}
        </div>
      );
  }
}
