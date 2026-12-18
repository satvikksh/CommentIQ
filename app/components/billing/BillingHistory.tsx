import Link from "next/link";
import { formatRupees, paymentStatuses, transactionTypes } from "@/lib/billing-contract";
import type { listPayments, listTokenTransactions, PaymentQuery, TokenQuery } from "@/services/billing-history";

export const paymentTitle = (status: string) => status.charAt(0) + status.slice(1).toLowerCase();
const date = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const labels: Record<string, string> = {
  WELCOME_BONUS: "Welcome bonus", WELCOME_EXPIRATION: "Welcome expiration", RECHARGE: "Recharge", ANALYSIS_RESERVATION: "Reservation",
  ANALYSIS_DEDUCTION: "Analysis used", ANALYSIS_REFUND: "Reservation released",
  REFUND_REVERSAL: "Refund reversal", ADMIN_ADJUSTMENT: "Admin adjustment",
  SUBSCRIPTION_ALLOCATION: "Monthly allocation", CREDIT_EXPIRATION: "Credit expiration", LEGACY_CONVERSION: "Legacy conversion", PROMOTIONAL_CREDIT: "Promotional credit",
};

export function PaymentList({ rows }: {
  rows: Awaited<ReturnType<typeof listPayments>>["rows"];
}) {
  return rows.length ? <ul className="stack gap-1">
    {rows.map((payment) => <li key={payment.orderId} className="list-row">
      <div className="stack gap-1 min-w-0">
        <strong>{payment.tokenQuantity.toLocaleString("en-IN")} tokens · {formatRupees(payment.amountInPaise)}</strong>
        <p className="meta-line">{date.format(payment.createdAt)} · {payment.paymentMethod ?? "Payment method pending"}</p>
        <p className="meta-line break-all">{payment.orderId}</p>
      </div>
      <div className="stack gap-1">
        <span className={"pill " + (payment.paymentStatus === "SUCCESS" ? "positive" : payment.paymentStatus === "FAILED" ? "negative" : "")}>
          {paymentTitle(payment.paymentStatus)}
        </span>
        {payment.refundedAmountInPaise > 0 && <span className="meta-line">{formatRupees(payment.refundedAmountInPaise)} refunded</span>}
      </div>
      <Link className="button" href={"/recharge/result?order_id=" + payment.orderId}>Payment details</Link>
    </li>)}
  </ul> : <p className="muted">No matching payment transactions.</p>;
}

export function TokenList({ rows }: { rows: Awaited<ReturnType<typeof listTokenTransactions>>["rows"] }) {
  return rows.length ? <ul className="stack gap-1">{rows.map((transaction) => {
    const quantity = transaction.transactionType === "ANALYSIS_RESERVATION" ? Math.abs(transaction.tokenQuantity).toLocaleString("en-IN") + " held" :
      (transaction.tokenQuantity > 0 ? "+" : "") + transaction.tokenQuantity.toLocaleString("en-IN");
    return <li className="list-row" key={transaction.id}>
      <div className="stack gap-1"><strong>{transaction.description}</strong><p className="meta-line">{labels[transaction.transactionType]} · {date.format(transaction.createdAt)}</p>
        {transaction.analysisTitle && <Link className="text-link text-sm" href={"/results?analysisId=" + transaction.analysisId}>{transaction.analysisTitle}</Link>}
      </div>
      <div className="stack gap-1"><strong>{quantity}</strong><p className="meta-line">{transaction.balanceAfter.toLocaleString("en-IN")} available · {transaction.reservedAfter} reserved</p></div>
    </li>;
  })}</ul> : <p className="muted">No matching token transactions.</p>;
}

export function HistoryFilters({ action, query, tab }: {
  action: string; query: PaymentQuery | TokenQuery; tab: "payments" | "tokens";
}) {
  return <form action={action} method="get" className="stack gap-2">
    <input type="hidden" name="tab" value={tab} />
    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
      <label className="field">Search<input name="search" maxLength={100} defaultValue={query.search} placeholder={tab === "payments" ? "Order ID or method" : "Description or order ID"} /></label>
      {tab === "payments" && "status" in query ? <label className="field">Status
        <select name="status" defaultValue={query.status}><option value="">All statuses</option>
          {paymentStatuses.map((status) => <option key={status} value={status}>{paymentTitle(status)}</option>)}</select>
      </label> : "type" in query && <label className="field">Transaction type
        <select name="type" defaultValue={query.type}><option value="">All types</option>
          {transactionTypes.map((type) => <option key={type} value={type}>{labels[type]}</option>)}</select>
      </label>}
      <label className="field">From date<input type="date" name="from" defaultValue={query.from} /></label>
      <label className="field">To date<input type="date" name="to" defaultValue={query.to} /></label>
      <label className="field">Sort<select name="sort" defaultValue={query.sort}><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select></label>
    </div>
    <div className="flex flex-wrap gap-2"><button className="button" type="submit">Apply filters</button><Link className="button subtle" href={action + "?tab=" + tab}>Clear filters</Link></div>
  </form>;
}

export function BillingPagination({ path, query, total }: {
  path: string; query: { page: number; limit: number } & Record<string, string | number>; total: number;
}) {
  const { page, limit } = query;
  if (page <= 1 && total <= limit) return null;
  const href = (next: number) => {
    const search = new URLSearchParams(Object.entries({ ...query, page: next }).map(([key, value]) => [key, String(value)]));
    return path + "?" + search;
  };
  return <nav className="flex flex-wrap gap-2 items-center" aria-label="Transaction pages">
    {page > 1 && <Link className="button" href={href(page - 1)}>Previous</Link>}
    <span className="meta-line">Page {page} · {total} transactions</span>
    {page * limit < total && <Link className="button" href={href(page + 1)}>Next</Link>}
  </nav>;
}
