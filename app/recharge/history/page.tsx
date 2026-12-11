import Link from "next/link";
import Workbench from "@/components/layout/Workbench";
import { BillingPagination, HistoryFilters, PaymentList, TokenList } from "@/components/billing/BillingHistory";
import { requireUser } from "@/lib/auth/server";
import { listPayments, listTokenTransactions, paymentQuery, tokenQuery } from "@/services/billing-history";

export const metadata = { title: "Transaction history" };

export default async function TransactionHistory({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireUser();
  const params = await searchParams;
  const tab = params.tab === "tokens" ? "tokens" : "payments";
  const schema = tab === "tokens" ? tokenQuery : paymentQuery;
  const parsed = schema.safeParse(params);
  const query = parsed.success ? parsed.data : schema.parse({});
  const data = "type" in query ?
    { kind: "tokens" as const, ...await listTokenTransactions(query, user.id) } :
    { kind: "payments" as const, ...await listPayments(query, user.id) };
  return <Workbench><div className="stack">
    <div className="flex flex-wrap items-center justify-between gap-2"><h1>Transaction history</h1><Link className="button" href="/recharge">Token wallet</Link></div>
    <nav className="flex gap-2" aria-label="Transaction history type">
      <Link className={"button" + (tab === "payments" ? " primary" : "")} aria-current={tab === "payments" ? "page" : undefined} href="/recharge/history?tab=payments">Payments</Link>
      <Link className={"button" + (tab === "tokens" ? " primary" : "")} aria-current={tab === "tokens" ? "page" : undefined} href="/recharge/history?tab=tokens">Token ledger</Link>
    </nav>
    <div className="panel stack">
      <HistoryFilters action="/recharge/history" tab={tab} query={query} />
      {!parsed.success && <p className="notice" role="status">Invalid filters were cleared.</p>}
      {data.kind === "tokens" ? <TokenList rows={data.rows} /> : <PaymentList rows={data.rows} />}
      <BillingPagination path="/recharge/history" query={{ ...query, tab }} total={data.total} />
    </div>
  </div></Workbench>;
}
