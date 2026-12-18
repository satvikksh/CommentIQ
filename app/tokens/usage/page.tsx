import Link from "next/link";
import Workbench from "@/components/layout/Workbench";
import { BillingPagination, HistoryFilters, TokenList } from "@/components/billing/BillingHistory";
import { WalletOverview } from "@/components/billing/Wallet";
import TokenUsageChart from "@/components/billing/TokenUsageChart";
import { requireUser } from "@/lib/auth/server";
import { getPlatform } from "@/services/platform";
import { creditInventory, getWallet, publicWallet } from "@/services/token-wallet";
import { listTokenTransactions, tokenQuery } from "@/services/billing-history";
import { consumptionSeries } from "@/services/token-reporting";
import { expireJobs } from "@/services/analysis-job";
import { monthlyAllowance, plans } from "@/lib/token-contract";

export const metadata = { title: "Token usage" };

export default async function TokenUsagePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const parsed = tokenQuery.safeParse(await searchParams);
  const query = parsed.success ? parsed.data : tokenQuery.parse({});
  await expireJobs({ userId: user.id });
  const [wallet, settings, history, daily, monthly] = await Promise.all([
    getWallet(user.id), getPlatform(), listTokenTransactions(query, user.id),
    consumptionSeries(user.id, "%Y-%m-%d", 30),
    consumptionSeries(user.id, "%Y-%m", 365),
  ]);
  const capacity = wallet.tokenScheme !== 2 || wallet.availableBalance < settings.tokens.minimumAnalysisTokens ? 0 :
    Math.floor(wallet.availableBalance * settings.tokens.commentsPerToken / settings.tokens.basicMultiplier);
  const inventory = await creditInventory(wallet);
  return <Workbench><div className="stack">
    <h1>Token usage</h1>
    <WalletOverview initial={publicWallet(wallet)} actions={false} commentsPerToken={settings.tokens.commentsPerToken} basicMultiplier={settings.tokens.basicMultiplier} minimumAnalysisTokens={settings.tokens.minimumAnalysisTokens} />
    <section className="panel stack"><h2>Available credit sources</h2>
      {wallet.tokenScheme !== 2 ? <p className="muted">The legacy balance is held until conversion is approved.</p> :
        <dl className="stats-grid">{inventory.sources.map(({ source, available }) => <div className="stat-box" key={source}><dt className="meta-line capitalize">{source}</dt><dd className="stat-value">{available.toLocaleString()}</dd></div>)}</dl>}
      <p className="meta-line">Next credit expiry {inventory.nextExpirationAt?.slice(0, 10) ?? "None scheduled"} · Lifetime allocations {(wallet.totalFreeTokens + wallet.totalPurchasedTokens).toLocaleString()} tokens</p>
    </section>
    <div className="grid gap-3 md:grid-cols-2">
      <section className="panel stack"><h2>Daily consumption</h2><p className="meta-line">Last 30 days</p><TokenUsageChart rows={daily} /></section>
      <section className="panel stack"><h2>Monthly consumption</h2><p className="meta-line">Last 12 months</p><TokenUsageChart rows={monthly} /></section>
    </div>
    <section className="panel stack" id="plans"><h2>Subscription plans</h2>
      <p className="muted text-sm">Your balance covers up to {capacity.toLocaleString()} Basic comments at the current conversion rate. The minimum analysis charge also applies. Plan changes take effect for allocations at renewal.</p>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{plans.map((plan) => <div className="panel stack gap-2" key={plan}>
        <h3 className="capitalize">{plan}</h3><strong>{monthlyAllowance(settings.tokens, plan).toLocaleString()} tokens/month</strong>
        <p className="meta-line">{Math.floor(monthlyAllowance(settings.tokens, plan) * settings.tokens.commentsPerToken / settings.tokens.basicMultiplier).toLocaleString()} Basic comments</p>
        {plan === (wallet.subscriptionPlan ?? "free") ? <span className="pill positive">Current plan</span> : <Link className="button w-fit" href="/support">Request {plan} plan</Link>}
      </div>)}</div>
      <Link className="button primary w-fit" href="/recharge#packages">Buy additional tokens</Link>
    </section>
    <section className="panel stack"><h2>Analysis and transaction history</h2>
      <p className="meta-line">{(wallet.totalReleased ?? 0).toLocaleString()} unused reserved tokens released · {(wallet.totalPromotional ?? 0).toLocaleString()} promotional tokens allocated</p>
      <HistoryFilters action="/tokens/usage" tab="tokens" query={query} />
      <TokenList rows={history.rows} />
      <BillingPagination path="/tokens/usage" query={{ ...query, tab: "tokens" }} total={history.total} />
      <Link className="text-link" href="/recharge/history?tab=payments">Purchase and cash refund history</Link>
    </section>
  </div></Workbench>;
}
