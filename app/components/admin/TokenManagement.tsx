"use client";

import { useState } from "react";
import { plans } from "@/lib/token-contract";
import { formatRupees } from "@/lib/billing-contract";
import type { adminTokenMetrics } from "@/services/token-reporting";
import { adminFetch } from "./client";
import { Confirmation, Result, Table, useAdminData } from "./shared";

type Preview = { userId: string; revision: number; ratio: number; before: number; after: number | null; reserved: number; migrated: boolean; blocked: boolean };

export default function TokenManagement() {
  const metrics = useAdminData<Awaited<ReturnType<typeof adminTokenMetrics>>>("tokens/metrics");
  const [userId, setUserId] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  async function loadPreview() {
    setBusy(true); setError(""); setPreview(undefined);
    try { setPreview(await adminFetch<Preview>("tokens/migration?userId=" + encodeURIComponent(userId))); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  async function mutate(event: React.FormEvent<HTMLFormElement>, conversion: boolean) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true); setError(""); setMessage("");
    try {
      await adminFetch("tokens/" + (conversion ? "migration" : "plan"), "POST", {
        userId, reason: form.get("reason"), confirmed: form.has("confirm"), password: form.get("password"),
        ...(conversion ? { revision: preview?.revision, ratio: preview?.ratio } : { plan: form.get("plan") }),
      });
      setPreview(undefined); setMessage(conversion ? "Wallet conversion recorded." : "Plan updated for the next renewal."); metrics.reload();
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  return <div className="stack">
    <section className="panel stack">
      <h2>AI usage and credit settlement · last 30 days</h2>
      {metrics.data && <>
        <dl className="stats-grid">
          {[
            ["Provider requests", metrics.data.requests], ["Retries", metrics.data.retries], ["AI input tokens", metrics.data.inputTokens ?? "Unavailable"],
            ["AI output tokens", metrics.data.outputTokens ?? "Unavailable"], ["Reported AI cost (USD)", metrics.data.reportedCostUsd ?? "Unavailable"],
            ["Requests with unknown cost", metrics.data.unknownCostRequests], ["Failed / partial / cancelled jobs", metrics.data.failures],
            ["Net recharge receipts", formatRupees(metrics.data.netRechargePaise)],
            ["Estimated receipts less AI cost", metrics.data.estimatedMarginPaise == null ? "Unavailable" : formatRupees(metrics.data.estimatedMarginPaise)],
          ].map(([label, value]) => <div className="stat-box" key={label}><dt className="meta-line">{label}</dt><dd className="stat-value">{value}</dd></div>)}
        </dl>
        <Table columns={["Transaction type", "Token quantity"]} rows={metrics.data.ledger.map((row) => ({ key: row.transactionType, cells: [row.transactionType, row._sum.tokenQuantity ?? 0] }))} />
        <Table columns={["Model", "Provider", "Requests", "AI tokens", "Reported USD", "Unknown costs"]} rows={metrics.data.models.map((row) => ({
          key: row.model + "/" + row.provider, cells: [row.model, row.provider ?? "Unavailable", row.requests, row.tokens ?? "Unavailable", row.cost ?? "Unavailable", row.unknownCosts],
        }))} />
        <h3>Recent analysis settlements</h3>
        <Table columns={["Job", "Mode", "Status", "Requested", "Successful", "Reserved", "Consumed", "Released", "AI cost USD"]} rows={metrics.data.jobs.map((row) => ({
          key: row.id, cells: [row.id, row.analysisMode ?? "Legacy", row.stage, row.maxResults, row.classified,
            row.reservedTokens ?? "—", row.consumedTokens ?? "—", row.releasedTokens ?? "—", row.providerCost ?? "Unavailable"],
        }))} />
        <p className="meta-line">Margin uses the configured USD/INR rate and known provider costs. Other infrastructure costs and subscription revenue are excluded.</p>
      </>}
      <Result error={metrics.error} />
    </section>
    <section className="panel stack">
      <h2>Subscriptions and legacy balance conversion</h2>
      <label className="field">Account ID<input value={userId} onChange={(event) => { setUserId(event.target.value); setPreview(undefined); }} /></label>
      <div className="admin-edit-grid">
        <form className="stack" onSubmit={(event) => void mutate(event, false)}>
          <label className="field">Plan<select name="plan">{plans.map((plan) => <option key={plan}>{plan}</option>)}</select></label>
          <Confirmation /><button className="button w-fit" disabled={busy || !userId}>Set subscription plan</button>
        </form>
        <div className="stack">
          <button className="button w-fit" disabled={busy || !userId} onClick={() => void loadPreview()}>Preview legacy conversion</button>
          {preview && <><p>Existing balance {preview.before} · approved ratio {preview.ratio || "Required"} · converted balance {preview.after ?? "Pending approval"}</p>
            <p className="meta-line">{preview.migrated ? "Already converted" : preview.blocked ? "Active reservations or payments must settle first" : "Purchased token sources and history are preserved"}</p>
            <form className="stack" onSubmit={(event) => void mutate(event, true)}><Confirmation password />
              <button className="button primary w-fit" disabled={busy || preview.migrated || preview.blocked || !preview.ratio}>Apply reviewed conversion</button></form></>}
        </div>
      </div>
      <Result {...{ error, message }} />
    </section>
  </div>;
}
