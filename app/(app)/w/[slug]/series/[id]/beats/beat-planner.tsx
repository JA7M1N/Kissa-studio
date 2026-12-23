"use client";

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { AlertTriangle, GripVertical, Plus, RefreshCw, Trash2, Wand2 } from "lucide-react";
import { apiFetch, jobErrorMessage, pollJob } from "@/lib/client-api";
import { beatDiff, retentionData } from "@/lib/beats/chart";
import { rulesForClient } from "@/lib/beats/client-rules";
import type { RuleIssue } from "@/lib/beats/rules";
import { CLIFFHANGER_TYPES, HOOK_TYPES, scoreColor, type Beat, type StoredScore } from "@/lib/schemas/beats";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { RetentionChart } from "./retention-chart";

type Ep = { id: string; number: number; title: string | null; status: string; assignee_id: string | null; beat: Beat | null; score: StoredScore | null };
type Format = { episode_count: number; paywall_episode: number; free_episodes: number };
type State = { episodes: Ep[]; rules: RuleIssue[]; format: Format };

const COLORS = { red: "bg-red-100 text-red-800", amber: "bg-amber-100 text-amber-800", green: "bg-green-100 text-green-800", none: "bg-muted text-muted-foreground" };

function ScoreBadge({ label, value, stale }: { label: string; value: number | undefined; stale?: boolean }) {
  return (
    <span className={`rounded px-1.5 py-0.5 text-xs tabular-nums ${COLORS[scoreColor(value)]} ${stale ? "opacity-50" : ""}`} title={stale ? "Beat changed since scoring" : undefined}>
      {label} {value ?? "–"}
    </span>
  );
}

export function BeatPlanner(props: {
  slug: string;
  seriesId: string;
  title: string;
  canEdit: boolean;
  initial: State;
  characters: { id: string; name: string; name_native: string }[];
  twistIds: string[];
  members: { user_id: string; label: string }[];
}) {
  const base = `/api/w/${props.slug}/series/${props.seriesId}/beats`;
  const [state, setState] = useState<State>(props.initial);
  const [job, setJob] = useState<{ label: string; progress: number } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Beat | null>(null);
  const [fix, setFix] = useState<{ ep: Ep; proposed: Beat } | null>(null);
  const [fixing, setFixing] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [count, setCount] = useState(props.initial.format.episode_count);

  const paywall = state.format.paywall_episode;
  const reload = useCallback(async () => setState(await apiFetch<State>(base)), [base]);
  const chartData = useMemo(() => retentionData(state.episodes, paywall), [state.episodes, paywall]);
  const charName = (id: string) => props.characters.find((c) => c.id === id)?.name ?? "?";

  async function runJob(url: string, label: string, body: unknown = {}) {
    try {
      const { job_id } = await apiFetch<{ job_id: string }>(url, { method: "POST", body: JSON.stringify(body) });
      setJob({ label, progress: 0 });
      const done = await pollJob(job_id, (j) => setJob({ label, progress: j.progress ?? 0 }), { intervalMs: 2000 });
      if (done.state === "completed") toast.success(`${label} finished`);
      else toast.error(jobErrorMessage(done));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setJob(null);
      await reload();
    }
  }

  async function act(fn: () => Promise<unknown>, ok?: string) {
    try {
      await fn();
      if (ok) toast.success(ok);
      await reload();
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function changePaywall(v: string) {
    const n = Number(v);
    // Re-run the deterministic paywall checks immediately, then persist.
    setState((s) => ({ ...s, format: { ...s.format, paywall_episode: n, free_episodes: n - 1 }, rules: rulesForClient(s.episodes, n, props.characters, props.twistIds) }));
    await act(() => apiFetch(`${base}/paywall`, { method: "PATCH", body: JSON.stringify({ paywall_episode: n }) }), `Paywall moved to episode ${n}`);
  }

  async function proposeFix(ep: Ep, instruction?: string) {
    setFixing(ep.id);
    try {
      const { proposed_beat } = await apiFetch<{ proposed_beat: Beat }>(`/api/w/${props.slug}/episodes/${ep.id}/beat/fix`, {
        method: "POST",
        body: JSON.stringify({ instruction }),
      });
      setFix({ ep, proposed: proposed_beat });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setFixing(null);
    }
  }

  async function saveBeat(ep: Ep, beat: Beat, fromFix = false) {
    const { number: _n, ...rest } = beat;
    void _n;
    await act(() => apiFetch(`/api/w/${props.slug}/episodes/${ep.id}/beat`, { method: "PATCH", body: JSON.stringify({ beat: rest, ...(fromFix ? { from_fix: true } : {}) }) }), "Beat saved");
  }

  async function drop(targetId: string) {
    if (!dragId || dragId === targetId) return;
    const ids = state.episodes.map((e) => e.id).filter((id) => id !== dragId);
    ids.splice(ids.indexOf(targetId), 0, dragId);
    setDragId(null);
    await act(() => apiFetch(`${base}/reorder`, { method: "POST", body: JSON.stringify({ order: ids }) }), "Episodes renumbered");
  }

  async function assign(assignee: string) {
    await act(
      () => apiFetch(`${base}/assign`, { method: "POST", body: JSON.stringify({ episode_ids: [...selected], assignee_id: assignee === "none" ? null : assignee }) }),
      "Assigned",
    );
    setSelected(new Set());
  }

  const pre = state.episodes.find((e) => e.number === paywall - 1);
  const paywallIssues = state.rules.filter((r) => r.rule === "paywall_strongest");
  const issuesFor = (n: number) => state.rules.filter((r) => r.episodes.includes(n));
  const hasBeats = state.episodes.some((e) => e.beat);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">{props.title} · Beats</h1>
        <Link className="text-sm underline" href={`/w/${props.slug}/series/${props.seriesId}/episodes`}>Episodes and scripts</Link>
        {props.canEdit && (
          <div className="ml-auto flex items-center gap-2">
            <Input type="number" className="w-20" min={props.initial.format.paywall_episode} max={120} value={count} onChange={(e) => setCount(Number(e.target.value))} title="Episodes" />
            <Button disabled={!!job} onClick={() => (!hasBeats || window.confirm("Regenerate every beat? Edited beats will be replaced.")) && runJob(`${base}/generate`, "Beat map", { episode_count: count })}>
              <Wand2 /> {hasBeats ? "Regenerate map" : "Generate beat map"}
            </Button>
            <Button variant="outline" disabled={!!job || !hasBeats} onClick={() => runJob(`${base}/score`, "Re-score")}>
              <RefreshCw /> Re-score all
            </Button>
          </div>
        )}
      </div>
      {job && (
        <p className="text-sm text-muted-foreground">
          {job.label}… {Math.round(job.progress)}%
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Retention curve</CardTitle>
          <CardDescription>Planned tension per episode, with hook and cliffhanger scores.</CardDescription>
        </CardHeader>
        <CardContent>
          <RetentionChart data={chartData} paywall={paywall} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Paywall planner</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex items-center gap-3">
            Paywall at episode
            <Select value={String(paywall)} onValueChange={changePaywall} disabled={!props.canEdit}>
              <SelectTrigger className="w-20">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[8, 9, 10, 11, 12].map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {n}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className="text-muted-foreground">Episodes 1–{paywall - 1} are free.</span>
          </div>
          {pre?.beat ? (
            <div className="rounded-md border p-3">
              <div className="mb-1 flex items-center gap-2 font-medium">
                Ep {pre.number}: {pre.beat.title}
                <ScoreBadge label="Cliff" value={pre.score?.cliffhanger_score} stale={pre.score?.stale} />
              </div>
              <div>{pre.beat.cliffhanger.text}</div>
              <div className="text-muted-foreground">Open question: {pre.beat.cliffhanger.open_question}</div>
              {props.canEdit && (
                <Button className="mt-2" size="sm" variant="outline" disabled={fixing === pre.id} onClick={() => proposeFix(pre, "STRENGTHEN_HALF_REVEAL")}>
                  <Wand2 /> Strengthen half-reveal
                </Button>
              )}
            </div>
          ) : (
            <p className="text-muted-foreground">No beat for episode {paywall - 1} yet.</p>
          )}
          {paywallIssues.map((r, i) => (
            <p key={i} className="flex items-center gap-2 text-amber-700">
              <AlertTriangle className="size-4" /> {r.message}
            </p>
          ))}
        </CardContent>
      </Card>

      {state.rules.filter((r) => r.rule !== "paywall_strongest").length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Structure checks</CardTitle>
            <CardDescription>Deterministic rules, independent of the AI scores.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1 text-sm">
            {state.rules
              .filter((r) => r.rule !== "paywall_strongest")
              .map((r, i) => (
                <p key={i} className="flex items-start gap-2">
                  <Badge variant={r.severity === "high" ? "destructive" : "secondary"}>{r.rule.replaceAll("_", " ")}</Badge> {r.message}
                </p>
              ))}
          </CardContent>
        </Card>
      )}

      {props.canEdit && selected.size > 0 && (
        <div className="sticky top-2 z-10 flex items-center gap-3 rounded-md border bg-background p-2 text-sm shadow">
          {selected.size} selected · assign to
          <Select onValueChange={assign}>
            <SelectTrigger className="w-56">
              <SelectValue placeholder="Choose a writer" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Unassigned</SelectItem>
              {props.members.map((m) => (
                <SelectItem key={m.user_id} value={m.user_id}>
                  {m.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </div>
      )}

      <div className="space-y-3">
        {state.episodes.map((ep) => {
          const issues = issuesFor(ep.number);
          const isEditing = editing === ep.id && draft;
          return (
            <Card
              key={ep.id}
              data-testid={`beat-${ep.number}`}
              draggable={props.canEdit && !isEditing}
              onDragStart={() => setDragId(ep.id)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => drop(ep.id)}
              className={`${ep.number >= 4 && ep.number <= 7 ? "border-amber-300" : ""} ${ep.number === paywall - 1 ? "border-red-400" : ""}`}
            >
              <CardContent className="space-y-2 pt-4 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  {props.canEdit && (
                    <>
                      <GripVertical className="size-4 cursor-grab text-muted-foreground" />
                      <input
                        type="checkbox"
                        checked={selected.has(ep.id)}
                        onChange={(e) => {
                          const next = new Set(selected);
                          if (e.target.checked) next.add(ep.id);
                          else next.delete(ep.id);
                          setSelected(next);
                        }}
                      />
                    </>
                  )}
                  <span className="font-semibold">Ep {ep.number}</span>
                  <span>{ep.beat?.title ?? ep.title ?? "Untitled"}</span>
                  {ep.beat && <Badge variant="outline">{ep.beat.arc_role.replaceAll("_", " ")}</Badge>}
                  {ep.beat && <Badge variant="outline">tension {ep.beat.tension}</Badge>}
                  <span className="ml-auto flex gap-1">
                    <ScoreBadge label="Hook" value={ep.score?.hook_score} stale={ep.score?.stale} />
                    <ScoreBadge label="Cliff" value={ep.score?.cliffhanger_score} stale={ep.score?.stale} />
                    <ScoreBadge label="Novelty" value={ep.score?.novelty_score} stale={ep.score?.stale} />
                  </span>
                  {ep.assignee_id && <Badge variant="secondary">{props.members.find((m) => m.user_id === ep.assignee_id)?.label ?? "assigned"}</Badge>}
                </div>

                {isEditing ? (
                  <BeatForm beat={draft} onChange={setDraft} onCancel={() => setEditing(null)} onSave={async () => { await saveBeat(ep, draft); setEditing(null); }} />
                ) : ep.beat ? (
                  <div className="grid gap-1">
                    <div>
                      <span className="font-medium">Hook ({ep.beat.hook.type}):</span> {ep.beat.hook.text}
                    </div>
                    <div>{ep.beat.escalation}</div>
                    <div>
                      <span className="font-medium">Cliffhanger ({ep.beat.cliffhanger.type}):</span> {ep.beat.cliffhanger.text}{" "}
                      <span className="text-muted-foreground">→ {ep.beat.cliffhanger.open_question}</span>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {ep.beat.location} · {ep.beat.characters.map(charName).join(", ")}
                      {ep.beat.twist_ids.length > 0 && ` · twists ${ep.beat.twist_ids.join(", ")}`}
                    </div>
                  </div>
                ) : (
                  <p className="text-muted-foreground">No beat yet.</p>
                )}

                {(ep.score?.issues?.length || issues.length || ep.score?.fix_suggestion) && !isEditing ? (
                  <ul className="list-disc pl-5 text-xs text-amber-800">
                    {ep.score?.issues?.map((x, i) => <li key={`s${i}`}>{x}</li>)}
                    {issues.map((r, i) => <li key={`r${i}`}>{r.message}</li>)}
                    {ep.score?.fix_suggestion && <li>Suggestion: {ep.score.fix_suggestion}</li>}
                  </ul>
                ) : null}

                {props.canEdit && !isEditing && (
                  <div className="flex gap-1">
                    {ep.beat && (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => { setEditing(ep.id); setDraft(structuredClone(ep.beat)); }}>
                          Edit
                        </Button>
                        <Button size="sm" variant="ghost" disabled={fixing === ep.id} onClick={() => proposeFix(ep)}>
                          <Wand2 /> {fixing === ep.id ? "Thinking…" : "Fix"}
                        </Button>
                      </>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => act(() => apiFetch(`${base}/episodes`, { method: "POST", body: JSON.stringify({ after: ep.number }) }), "Episode added")}>
                      <Plus /> Add after
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => window.confirm(`Delete episode ${ep.number}?`) && act(() => apiFetch(`/api/w/${props.slug}/episodes/${ep.id}`, { method: "DELETE" }), "Episode removed")}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Dialog open={!!fix} onOpenChange={(o) => !o && setFix(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Proposed fix for episode {fix?.ep.number}</DialogTitle>
          </DialogHeader>
          <div className="max-h-[60vh] space-y-3 overflow-y-auto text-sm" data-testid="fix-diff">
            {fix &&
              beatDiff(fix.ep.beat as unknown as Record<string, unknown>, fix.proposed as unknown as Record<string, unknown>).map((d) => (
                <div key={d.field}>
                  <div className="text-xs font-medium uppercase text-muted-foreground">{d.field}</div>
                  <div className="bg-red-50 px-2 py-1 line-through decoration-red-400">{d.before || "—"}</div>
                  <div className="bg-green-50 px-2 py-1">{d.after || "—"}</div>
                </div>
              ))}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                void fetch(`/api/w/${props.slug}/analytics`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ event: "beat_fix_rejected", props: { number: fix?.ep.number } }) }).catch(() => undefined);
                setFix(null);
              }}
            >
              Reject
            </Button>
            <Button
              onClick={async () => {
                if (fix) await saveBeat(fix.ep, fix.proposed, true);
                setFix(null);
              }}
            >
              Accept
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function BeatForm({ beat, onChange, onSave, onCancel }: { beat: Beat; onChange: (b: Beat) => void; onSave: () => void; onCancel: () => void }) {
  const set = (patch: Partial<Beat>) => onChange({ ...beat, ...patch });
  return (
    <div className="grid gap-2">
      <Input value={beat.title} onChange={(e) => set({ title: e.target.value })} />
      <div className="flex gap-2">
        <Select value={beat.hook.type} onValueChange={(v) => set({ hook: { ...beat.hook, type: v as Beat["hook"]["type"] } })}>
          <SelectTrigger className="w-32">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {HOOK_TYPES.map((t) => (
              <SelectItem key={t} value={t}>
                {t}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Textarea rows={2} value={beat.hook.text} onChange={(e) => set({ hook: { ...beat.hook, text: e.target.value } })} />
      </div>
      <Textarea rows={3} value={beat.escalation} onChange={(e) => set({ escalation: e.target.value })} />
      <div className="flex gap-2">
        <Select value={beat.cliffhanger.type} onValueChange={(v) => set({ cliffhanger: { ...beat.cliffhanger, type: v as Beat["cliffhanger"]["type"] } })}>
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CLIFFHANGER_TYPES.map((t) => (
              <SelectItem key={t} value={t}>
                {t}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Textarea rows={2} value={beat.cliffhanger.text} onChange={(e) => set({ cliffhanger: { ...beat.cliffhanger, text: e.target.value } })} />
      </div>
      <Input value={beat.cliffhanger.open_question} onChange={(e) => set({ cliffhanger: { ...beat.cliffhanger, open_question: e.target.value } })} />
      <div className="flex items-center gap-2">
        Tension
        <Input type="number" min={1} max={10} className="w-20" value={beat.tension} onChange={(e) => set({ tension: Math.max(1, Math.min(10, Number(e.target.value))) })} />
        <Input value={beat.location} onChange={(e) => set({ location: e.target.value })} />
      </div>
      <div className="flex gap-2">
        <Button size="sm" onClick={onSave}>
          Save
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
