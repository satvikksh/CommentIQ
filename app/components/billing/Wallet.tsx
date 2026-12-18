"use client";

import Link from "next/link";
import { Coins, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { formatRupees, walletChangedEvent, type WalletBalance } from "@/lib/billing-contract";

function useWallet(initial?: WalletBalance) {
  const [updated, setUpdated] = useState<{ initial?: WalletBalance; value: WalletBalance }>();
  useEffect(() => {
    let request: AbortController | undefined;
    const refresh = () => {
      request?.abort();
      const current = new AbortController();
      request = current;
      void fetch("/api/tokens/balance", { signal: current.signal, cache: "no-store" }).then(async (response) => {
        if (response.ok && !current.signal.aborted) {
          const { data } = await response.json();
          if (!current.signal.aborted) setUpdated({ initial, value: data });
        }
      }).catch(() => {});
    };
    if (!initial) refresh();
    window.addEventListener(walletChangedEvent, refresh);
    window.addEventListener("focus", refresh);
    return () => {
      request?.abort();
      window.removeEventListener(walletChangedEvent, refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [initial]);
  return updated?.initial === initial && updated ? updated.value : initial;
}

export function WalletBadge({ initial }: { initial?: WalletBalance }) {
  const wallet = useWallet(initial);
  const tokens = wallet?.availableBalance.toLocaleString("en-IN") ?? "–";
  return <div className="wallet-nav">
    <Link className="button wallet-balance" href="/recharge" aria-label={wallet ? tokens + " available tokens. Open wallet" : "Open token wallet"}>
      <Coins size={16} aria-hidden /> <span>{tokens}</span><span className="wallet-nav-label">tokens</span>
    </Link>
    <Link className="button wallet-recharge" href="/recharge#packages" aria-label="Recharge tokens">
      <Plus size={15} aria-hidden /><span className="wallet-nav-label">Recharge</span>
    </Link>
  </div>;
}

export function WalletOverview({ initial, actions = true, commentsPerToken = 100, basicMultiplier = 1, minimumAnalysisTokens = 1 }: { initial: WalletBalance; actions?: boolean; commentsPerToken?: number; basicMultiplier?: number; minimumAnalysisTokens?: number }) {
  const wallet = useWallet(initial) ?? initial;
  const stats = [
    ["Available tokens", wallet.availableBalance.toLocaleString("en-IN")],
    ["Monthly allocated", wallet.monthlyAllocated.toLocaleString("en-IN")],
    ["Reserved tokens", wallet.reservedBalance.toLocaleString("en-IN")],
    ["Estimated Basic comments", wallet.migrationRequired ? "—" : (wallet.availableBalance < minimumAnalysisTokens ? 0 : Math.floor(wallet.availableBalance * commentsPerToken / basicMultiplier)).toLocaleString("en-IN")],
    ["Purchased tokens", wallet.totalPurchasedTokens.toLocaleString("en-IN")],
    ["Used tokens", wallet.totalConsumedTokens.toLocaleString("en-IN")],
    ["Lifetime recharges", formatRupees(wallet.totalRechargeAmountInPaise)],
  ];
  return <section className="panel stack">
    <div className="flex items-center justify-between flex-wrap gap-2">
      <h2 className="flex items-center gap-2"><Coins size={20} className="accent-text" aria-hidden /> Token wallet</h2>
      {wallet.reservedBalance > 0 && <small className="muted">{wallet.reservedBalance} reserved for analyses in progress</small>}
    </div>
    <dl className="stats-grid">{stats.map(([label, value]) => <div className="stat-box" key={label}>
      <dt className="meta-line">{label}</dt><dd className="stat-value">{value}</dd>
    </div>)}</dl>
    <div className="stack gap-1">
      <p className="meta-line">{wallet.plan[0].toUpperCase() + wallet.plan.slice(1)} plan · {wallet.monthlyConsumed} used this month{wallet.nextRenewalAt && " · Renews " + new Date(wallet.nextRenewalAt).toISOString().slice(0, 10)}</p>
      <progress className="progress-track" value={Math.min(wallet.monthlyConsumed, wallet.monthlyAllocated)} max={Math.max(1, wallet.monthlyAllocated)} aria-label="Monthly allocation used" />
      {wallet.migrationRequired && <p className="notice danger">Your legacy balance is preserved. Contact support to approve its conversion to comment-based credits.</p>}
    </div>
    {actions && <div className="flex flex-wrap gap-2">
      <Link href="/recharge#packages" className="button primary"><Plus size={16} aria-hidden /> Recharge tokens</Link>
      <Link href="/recharge/history" className="button">Transaction history</Link>
      <Link href="/tokens/usage" className="button">Token usage</Link>
      <Link href="/tokens/usage#plans" className="button">Upgrade plan</Link>
    </div>}
  </section>;
}
