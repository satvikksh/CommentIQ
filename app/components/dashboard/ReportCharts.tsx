"use client";

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis, Cell, Legend, LineChart, Line } from "recharts";

const tooltipStyle = { backgroundColor: "var(--card)", borderColor: "var(--border)", color: "var(--foreground)", fontSize: ".82rem", borderRadius: ".5rem" };
const axis = { fill: "var(--muted-foreground)", fontSize: 11 };

export function SentimentBars({ counts }: { counts: { Positive: number; Negative: number; Neutral: number }; }) {
  const data = Object.entries(counts).map(([label, value]) => ({ label, value, fill: "var(--" + label.toLowerCase() + ")" }));
  if (!data.some(({ value }) => value > 0)) return <p className="muted text-sm">No sentiment classifications are available.</p>;
  return <div className="w-full min-w-0" style={{ height: 194 }}>
    <ResponsiveContainer width="100%" height="100%" minWidth={1}>
      <BarChart data={data} accessibilityLayer margin={{ left: -16, right: 7, top: 8 }}>
        <CartesianGrid vertical={false} stroke="var(--border)" /><XAxis dataKey="label" tick={axis} axisLine={false} tickLine={false} />
        <YAxis allowDecimals={false} tick={axis} axisLine={false} tickLine={false} />
        <Tooltip contentStyle={tooltipStyle} labelStyle={{ color: "var(--foreground)" }} cursor={{ fill: "var(--muted)" }} />
        <Bar dataKey="value" name="Comments" radius={[4, 4, 0, 0]} maxBarSize={44} isAnimationActive={false}>
          {data.map((item) => <Cell key={item.label} fill={item.fill} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  </div>;
}

export function SentimentTrend({ rows }: { rows: { month: string; Positive: number; Negative: number; Neutral: number }[] }) {
  if (!rows.length) return <p className="muted text-sm">Trend data will appear after your first classified analysis.</p>;
  return <div style={{ height: 220 }} className="w-full min-w-0">
    <ResponsiveContainer width="100%" height="100%" minWidth={1}>
      <LineChart data={rows} accessibilityLayer margin={{ left: -16, right: 8, top: 8 }}>
        <CartesianGrid vertical={false} stroke="var(--border)" /><XAxis dataKey="month" tick={axis} axisLine={false} tickLine={false} />
        <YAxis allowDecimals={false} tick={axis} axisLine={false} />
        <Tooltip contentStyle={tooltipStyle} labelStyle={{ color: "var(--foreground)" }} />
        <Legend />
        {["Positive", "Neutral", "Negative"].map((item) => <Line key={item} dataKey={item} stroke={"var(--" + item.toLowerCase() + ")"} strokeWidth={2} isAnimationActive={false} />)}
      </LineChart>
    </ResponsiveContainer>
  </div>;
}
