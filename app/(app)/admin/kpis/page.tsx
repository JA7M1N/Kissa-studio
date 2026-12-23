import { kpiReport } from "@/lib/server/kpis";
import { formatInr } from "@/lib/billing/plans";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const p = (v: number | null) => (v == null ? "—" : `${v}%`);
const inr = (v: number | null) => (v == null ? "—" : formatInr(v));

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
      </CardHeader>
      {sub && <CardContent className="text-xs text-muted-foreground">{sub}</CardContent>}
    </Card>
  );
}

export default async function KpisPage() {
  const k = await kpiReport();
  const cur = k.economics[0];
  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-semibold">KPIs</h1>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Activation and quality</h2>
        <div className="grid gap-4 md:grid-cols-3 lg:grid-cols-5">
          <Stat label="Median sign-up → first scored beat map" value={k.activation.median_minutes == null ? "—" : `${Math.round(k.activation.median_minutes)} min`} sub={`${k.activation.activated} of ${k.activation.workspaces} workspaces activated`} />
          <Stat label="AI drafts approved in ≤ 1 review round" value={p(k.quality.ai_first_round_pct)} sub={`${k.quality.ai_approved_first_round} of ${k.quality.ai_approved} AI-drafted approvals`} />
          <Stat label="Translated lines accepted unedited" value={p(k.quality.lines_unedited_pct)} sub={`${k.quality.lines_unedited} of ${k.quality.lines_approved} approved lines`} />
          <Stat label="Evaluator agreement" value={p(k.quality.evaluator_agreement_pct)} sub={`${k.quality.calibrated_episodes} calibrated episodes`} />
          <Stat label="Exports with compliance manifest" value={p(k.compliance.manifest_pct)} sub={`${k.compliance.exports_with_manifest} of ${k.compliance.exports}; takedown SLA ${p(k.compliance.takedown_sla_pct)} (${k.compliance.takedowns_open} open)`} />
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Unit economics (IST months, excl. GST)</h2>
        {cur && (
          <div className="grid gap-4 md:grid-cols-4">
            <Stat label={`Gross margin per dubbed minute (${cur.month.slice(0, 7)})`} value={inr(cur.margin_per_min_paise)} sub={`revenue ${inr(cur.loc_revenue_per_min_paise)} − vendor cost ${inr(cur.vendor_cost_per_min_paise)} per minute`} />
            <Stat label="Localization gross margin" value={p(cur.loc_gross_margin_pct)} sub={`${cur.dubbed_minutes} dubbed minutes`} />
            <Stat label="Overall gross margin" value={p(cur.gross_margin_pct)} sub={`revenue ${formatInr(cur.revenue_paise)}`} />
            <Stat label="Effective price per credit-minute" value={formatInr(k.price_per_credit_minute_paise)} sub="from credit packs sold (list price if none)" />
          </div>
        )}
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Month</TableHead>
              <TableHead className="text-right">Revenue</TableHead>
              <TableHead className="text-right">Loc. revenue</TableHead>
              <TableHead className="text-right">LLM</TableHead>
              <TableHead className="text-right">TTS</TableHead>
              <TableHead className="text-right">Media vendors</TableHead>
              <TableHead className="text-right">Dubbed min</TableHead>
              <TableHead className="text-right">Cost / min</TableHead>
              <TableHead className="text-right">Margin / min</TableHead>
              <TableHead className="text-right">Gross margin</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {k.economics.map((m) => (
              <TableRow key={m.month} className="tabular-nums">
                <TableCell>{m.month.slice(0, 7)}</TableCell>
                <TableCell className="text-right">{formatInr(m.revenue_paise)}</TableCell>
                <TableCell className="text-right">{formatInr(m.loc_revenue_paise)}</TableCell>
                <TableCell className="text-right">{formatInr(m.llm_paise)}</TableCell>
                <TableCell className="text-right">{formatInr(m.tts_paise)}</TableCell>
                <TableCell className="text-right">{formatInr(m.media_paise)}</TableCell>
                <TableCell className="text-right">{m.dubbed_minutes}</TableCell>
                <TableCell className="text-right">{inr(m.vendor_cost_per_min_paise)}</TableCell>
                <TableCell className="text-right">{inr(m.margin_per_min_paise)}</TableCell>
                <TableCell className="text-right">{p(m.gross_margin_pct)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">AI cost per series</h2>
          <Table>
            <TableHeader><TableRow><TableHead>Series</TableHead><TableHead className="text-right">LLM</TableHead><TableHead className="text-right">TTS</TableHead><TableHead className="text-right">Per episode</TableHead></TableRow></TableHeader>
            <TableBody>
              {k.series_cost.map((s) => (
                <TableRow key={s.series_id} className="tabular-nums">
                  <TableCell>{s.title}<div className="text-xs text-muted-foreground">{s.workspace}</div></TableCell>
                  <TableCell className="text-right">{formatInr(s.llm_paise)}</TableCell>
                  <TableCell className="text-right">{formatInr(s.tts_paise)}</TableCell>
                  <TableCell className="text-right">{inr(s.per_episode_paise)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Usage by workspace</h2>
          <Table>
            <TableHeader><TableRow><TableHead>Workspace</TableHead><TableHead>Month</TableHead><TableHead className="text-right">Dubbed min</TableHead><TableHead className="text-right">Credit-min</TableHead></TableRow></TableHeader>
            <TableBody>
              {k.usage.by_workspace_month.map((u) => (
                <TableRow key={`${u.workspace_id}${u.month}`} className="tabular-nums">
                  <TableCell>{u.name}</TableCell>
                  <TableCell>{u.month.slice(0, 7)}</TableCell>
                  <TableCell className="text-right">{u.dubbed_minutes}</TableCell>
                  <TableCell className="text-right">{u.credit_minutes}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <h3 className="pt-2 font-medium">Series per workspace</h3>
          <ul className="text-sm">
            {k.usage.series_per_workspace.map((w) => <li key={w.workspace_id}>{w.name}: {w.series}</li>)}
          </ul>
        </section>
      </div>
    </div>
  );
}
