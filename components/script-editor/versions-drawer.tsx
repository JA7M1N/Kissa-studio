"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { apiFetch } from "@/lib/client-api";
import type { Block, ScriptContent } from "@/lib/schemas/script";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { DiffView } from "./diff-view";

type V = { id: string; version_no: number; source: string; ai_share_pct: number; label: string | null; created_at: string; est_total_ms: number | null };

/** Version history: list, label milestones, diff against the editor, restore (as a new version). */
export function VersionsDrawer(props: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  base: string;
  currentBlocks: Block[];
  canEdit: boolean;
  lang: string;
  onRestored: (v: { id: string; version_no: number; ai_share_pct: number; source: string }, blocks: Block[]) => void;
}) {
  const [versions, setVersions] = useState<V[]>([]);
  const [diff, setDiff] = useState<{ v: V; blocks: Block[] } | null>(null);

  useEffect(() => {
    if (!props.open) return;
    apiFetch<{ versions: V[] }>(`${props.base}/versions`)
      .then((r) => setVersions(r.versions))
      .catch((e) => toast.error(e.message));
  }, [props.open, props.base]);

  async function showDiff(v: V) {
    const { version } = await apiFetch<{ version: { content: ScriptContent } }>(`${props.base}/versions/${v.id}`);
    setDiff({ v, blocks: version.content.blocks });
  }

  async function label(v: V) {
    const l = window.prompt("Milestone label", v.label ?? "");
    if (l === null) return;
    await apiFetch(`${props.base}/versions/${v.id}`, { method: "PATCH", body: JSON.stringify({ label: l || null }) }).catch((e) => toast.error(e.message));
    setVersions(versions.map((x) => (x.id === v.id ? { ...x, label: l || null } : x)));
  }

  async function restore(v: V) {
    if (!window.confirm(`Restore v${v.version_no}? Your current text is kept in history.`)) return;
    try {
      const { version } = await apiFetch<{ version: { id: string; version_no: number } }>(`${props.base}/versions/${v.id}/restore`, { method: "POST" });
      const full = await apiFetch<{ version: { id: string; version_no: number; ai_share_pct: number; source: string; content: ScriptContent } }>(`${props.base}/versions/${version.id}`);
      props.onRestored(full.version, full.version.content.blocks);
      toast.success(`Restored as v${version.version_no}`);
      props.onOpenChange(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Restore failed");
    }
  }

  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-3xl">
        <SheetHeader>
          <SheetTitle>Version history</SheetTitle>
        </SheetHeader>
        <div className="space-y-4 p-4">
          <ul className="divide-y text-sm">
            {versions.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center gap-2 py-2">
                <span className="font-medium tabular-nums">v{v.version_no}</span>
                <Badge variant="outline">{v.source}</Badge>
                <span className="text-muted-foreground text-xs">AI {v.ai_share_pct}% · {new Date(v.created_at).toLocaleString()}</span>
                {v.label && <Badge>{v.label}</Badge>}
                <span className="ml-auto flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => showDiff(v)}>Diff</Button>
                  {props.canEdit && <Button size="sm" variant="ghost" onClick={() => label(v)}>Label</Button>}
                  {props.canEdit && <Button size="sm" variant="ghost" onClick={() => restore(v)}>Restore</Button>}
                </span>
              </li>
            ))}
          </ul>
          {diff && <DiffView left={diff.blocks} right={props.currentBlocks} leftLabel={`v${diff.v.version_no}`} rightLabel="Editor now" lang={props.lang} />}
        </div>
      </SheetContent>
    </Sheet>
  );
}
