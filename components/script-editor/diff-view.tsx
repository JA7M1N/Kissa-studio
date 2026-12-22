"use client";

import type { Block } from "@/lib/schemas/script";
import { pairBlocks } from "@/lib/script/diff";

/** Side-by-side, word-level diff of two versions (Indic-safe: words are grapheme sequences). */
export function DiffView({ left, right, leftLabel, rightLabel, lang }: { left: Block[]; right: Block[]; leftLabel: string; rightLabel: string; lang?: string }) {
  const rows = pairBlocks(left, right);
  const changed = rows.filter((r) => r.left !== r.right).length;
  return (
    <div className="space-y-2" lang={lang}>
      <p className="text-muted-foreground text-xs">{changed} of {rows.length} blocks changed</p>
      <div className="grid grid-cols-2 gap-x-4 text-sm">
        <div className="text-muted-foreground border-b pb-1 text-xs font-semibold">{leftLabel}</div>
        <div className="text-muted-foreground border-b pb-1 text-xs font-semibold">{rightLabel}</div>
        {rows.map((r) => (
          <div key={r.id} className={`contents ${r.left === r.right ? "text-muted-foreground" : ""}`}>
            <div className="script-text border-b py-1 whitespace-pre-wrap">
              {r.parts.filter((p) => p.op !== 1).map((p, i) => (
                <span key={i} className={p.op === -1 ? "diff-del" : undefined}>
                  {p.text}
                </span>
              ))}
            </div>
            <div className="script-text border-b py-1 whitespace-pre-wrap">
              {r.parts.filter((p) => p.op !== -1).map((p, i) => (
                <span key={i} className={p.op === 1 ? "diff-ins" : undefined}>
                  {p.text}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
