/** Placeholder "screenshot" of the beat map, drawn in HTML so it costs no image bytes. Replace with real screenshots when available. */
const EPISODES = [
  { n: 1, title: "Gate par thappad", hook: 8.5, cliff: 8 },
  { n: 4, title: "Nakli report", hook: 8, cliff: 7.5 },
  { n: 5, title: "Meera ka shak", hook: 6.5, cliff: 7, flag: "drop-off" },
  { n: 10, title: "DNA ka aadha sach", hook: 8, cliff: 9.5, flag: "paywall" },
  { n: 11, title: "Waaris kaun?", hook: 9, cliff: 8.5 },
];

function Bar({ v, label }: { v: number; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-6 text-[10px] text-muted-foreground">{label}</span>
      <div className="h-1.5 flex-1 rounded bg-muted" aria-hidden>
        <div className={`h-1.5 rounded ${v >= 7.5 ? "bg-emerald-600" : "bg-amber-600"}`} style={{ width: `${v * 10}%` }} />
      </div>
      <span className="w-6 text-right text-[10px] tabular-nums">{v}</span>
    </div>
  );
}

export function BeatMapMock({ alt }: { alt: string }) {
  return (
    <figure role="img" aria-label={alt} className="rounded-xl border bg-card p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between text-xs text-muted-foreground">
        <span className="font-medium text-foreground">Rajgarh Ka Waaris · 60 eps · Hinglish</span>
        <span>paywall → ep 11</span>
      </div>
      <ul className="space-y-2">
        {EPISODES.map((e) => (
          <li key={e.n} className="rounded-lg border p-2">
            <div className="mb-1 flex items-center gap-2 text-xs">
              <span className="rounded bg-muted px-1.5 font-mono">{e.n}</span>
              <span className="font-medium">{e.title}</span>
              {e.flag === "drop-off" && <span className="ml-auto rounded bg-amber-100 px-1.5 text-[10px] text-amber-900">ep 4–7</span>}
              {e.flag === "paywall" && <span className="ml-auto rounded bg-violet-100 px-1.5 text-[10px] text-violet-900">half-reveal</span>}
            </div>
            <Bar v={e.hook} label="H" />
            <Bar v={e.cliff} label="C" />
          </li>
        ))}
      </ul>
    </figure>
  );
}
