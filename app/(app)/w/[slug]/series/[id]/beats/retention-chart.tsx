"use client";

import { Bar, CartesianGrid, ComposedChart, Legend, Line, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { ChartPoint } from "@/lib/beats/chart";

/** Planned tension (line) with hook / cliffhanger scores (bars), drop-off band and paywall line. */
export function RetentionChart({ data, paywall }: { data: ChartPoint[]; paywall: number }) {
  return (
    <div className="h-72 w-full" data-testid="retention-chart">
      <ResponsiveContainer>
        <ComposedChart data={data} margin={{ top: 16, right: 16, left: 0, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="episode" tickLine={false} />
          <YAxis domain={[0, 10]} tickLine={false} width={28} />
          <Tooltip />
          <Legend />
          <ReferenceArea x1={1} x2={paywall - 1} fill="#16a34a" fillOpacity={0.05} label={{ value: "Free", position: "insideTopLeft", fontSize: 11 }} />
          <ReferenceArea x1={4} x2={7} fill="#f59e0b" fillOpacity={0.18} label={{ value: "Drop-off zone", position: "insideTop", fontSize: 11 }} />
          <ReferenceLine x={paywall} stroke="#dc2626" strokeWidth={2} label={{ value: `Paywall ep ${paywall}`, position: "top", fontSize: 11, fill: "#dc2626" }} />
          <Bar dataKey="hook" name="Hook score" fill="#6366f1" fillOpacity={0.55} barSize={6} />
          <Bar dataKey="cliffhanger" name="Cliffhanger score" fill="#ec4899" fillOpacity={0.55} barSize={6} />
          <Line dataKey="tension" name="Planned tension" stroke="#0f172a" strokeWidth={2} dot={false} connectNulls type="monotone" />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
