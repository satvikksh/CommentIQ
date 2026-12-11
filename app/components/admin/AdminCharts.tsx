"use client";

import { useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Loading, Result, useAdminData } from "./shared";

type Statistics = { cards: Record<string, Record<string, string | number>>; charts: Record<string, { name: string; value: number }[]> };
export default function AdminCharts() {
  const [range, setRange] = useState("month30");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const query = new URLSearchParams({ range, ...(range === "custom" && { ...(from && { from }), ...(to && { to }) }) });
  const { data, error } = useAdminData<Statistics>("dashboard?" + query);
  return <div className="stack">
    <div className="panel flex flex-wrap gap-3"><label className="field">Report period<select value={range} onChange={(event) => setRange(event.target.value)}>
      <option value="today">Today</option><option value="week">Last 7 days</option><option value="month30">Last 30 days</option>
      <option value="month">This month</option><option value="year">This year</option><option value="custom">Custom range</option>
    </select></label>{range === "custom" && <>
      <label className="field">From<input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
      <label className="field">Through<input type="date" value={to} min={from} onChange={(event) => setTo(event.target.value)} /></label></>}</div>
    <Result error={error} />
    {!data && !error && <Loading />}
    {data && <>{Object.entries(data.cards).map(([title, values]) => <section className="panel stack" key={title}><h2>{title}</h2>
      <dl className="admin-metrics">{Object.entries(values).map(([name, value]) => <div key={name} className="admin-metric">
        <dt className="meta-line">{name}</dt><dd>{value.toLocaleString("en-IN")}</dd>
      </div>)}</dl>
    </section>)}
      <div className="admin-charts">{Object.entries(data.charts).map(([title, values]) => <section className="panel stack" key={title}>
        <h2>{title}</h2>
        {values.length ? <div className="admin-chart" aria-label={title} role="group">
          <ResponsiveContainer width="100%" height={220} minWidth={0}><BarChart data={values} margin={{ left: 0, right: 6, top: 4, bottom: 4 }}>
            <CartesianGrid stroke="var(--border)" vertical={false} /><XAxis dataKey="name" stroke="var(--muted-foreground)" fontSize={10} minTickGap={26} />
            <YAxis stroke="var(--muted-foreground)" fontSize={10} width={46} allowDecimals={false} />
            <Tooltip contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8 }}
              labelStyle={{ color: "var(--foreground)" }} itemStyle={{ color: "var(--foreground)" }} />
            <Bar dataKey="value" name={title} fill="var(--accent-ink)" radius={[3, 3, 0, 0]} />
          </BarChart></ResponsiveContainer></div> : <p className="muted">No activity in this period.</p>}
      </section>)}</div>
    </>}
  </div>;
}

