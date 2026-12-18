"use client";

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export default function TokenUsageChart({ rows }: { rows: { period: string; tokens: number }[] }) {
  if (!rows.length) return <p className="muted">No consumption in this period.</p>;
  return <div className="w-full min-w-0" style={{ height: 215 }}>
    <ResponsiveContainer width="100%" height="100%" minWidth={1}>
      <BarChart data={rows} accessibilityLayer margin={{ left: -14, top: 10, right: 10 }}>
        <CartesianGrid vertical={false} stroke="var(--border)" />
        <XAxis dataKey="period" tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
        <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} />
        <Tooltip contentStyle={{ background: "var(--card)", color: "var(--foreground)" }} />
        <Bar dataKey="tokens" name="Consumed tokens" fill="var(--primary)" radius={[4, 4, 0, 0]} isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  </div>;
}
