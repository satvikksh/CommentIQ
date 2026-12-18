"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { formatRupees, paymentStatuses, type WalletBalance } from "@/lib/billing-contract";
import { adminFetch, displayDate } from "./client";
import { Confirmation, Loading, PageButtons, Result, Table, useAdminData } from "./shared";

type Row = Record<string, unknown>;
type Page = { rows: Row[]; total: number; page: number; limit: number };
type Query = Record<string, string>;
const str = (value: unknown) => typeof value === "string" ? value : value == null ? "—" : String(value);
const money = (value: unknown) => formatRupees(Number(value) || 0);
const number = (value: unknown) => Number(value ?? 0).toLocaleString("en-IN");
const statuses = ["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"];

function Filter({ section, submit }: { section: string; submit: (filter: Query) => void }) {
  return <form className="flex flex-wrap gap-3 items-end" onSubmit={(event) => {
    event.preventDefault();
    submit(Object.fromEntries([...new FormData(event.currentTarget)].map(([key, value]) => [key, String(value)])));
  }}>
    {section !== "support" && <label className="field">Search<input name="search" type="search" maxLength={100}
      placeholder={section === "users" ? "Name or email" : section === "payments" ? "Order, name or email" : "Actor, target or reason"} /></label>}
    {section === "audit-logs" ? <label className="field">Action<input name="action" maxLength={90} /></label> :
      <label className="field">Status<select name="status"><option value="">All statuses</option>
        {(section === "users" ? ["active", "suspended", "unverified", "analysis", "recharge"] :
          section === "payments" ? paymentStatuses : statuses).map((status) => <option key={status}>{status}</option>)}
      </select></label>}
    {section !== "audit-logs" && section !== "support" && <label className="field">Sort<select name="sort">
      <option value="newest">Newest first</option><option value="oldest">Oldest first</option>
      {section === "users" && <><option value="name">Name</option><option value="email">Email</option></>}
    </select></label>}
    {["audit-logs", "payments"].includes(section) && <><label className="field">From<input type="date" name="from" /></label>
      <label className="field">Through<input type="date" name="to" /></label></>}
    <button className="button" type="submit">Apply filters</button>
  </form>;
}

const columns: Record<string, string[]> = {
  users: ["Account", "Registered", "Last active", "Status", "Available", "Reserved", "Welcome tokens", "Purchased", "Used", "Analyses", "Recharge", "Last analysis", "Profile"],
  payments: ["Order", "Cashfree payment", "Account", "Amount", "Tokens", "Status", "Credited", "Method", "Created"],
  support: ["Ticket", "Account", "Subject", "Status", "Priority", "Created", "Updated"],
  "audit-logs": ["Time", "Administrator", "Action", "Target", "Reason", "Status", "Details"],
};

function listCells(section: string, row: Row) {
  if (section === "users") {
    const id = str(row.id);
    const wallet = row.wallet as WalletBalance | null;
    return [
      <div className="flex gap-2 items-center" key="account">{typeof row.image === "string" && /^https:\/\//i.test(row.image) &&
        // eslint-disable-next-line @next/next/no-img-element
        <img src={row.image} width={30} height={30} alt="" referrerPolicy="no-referrer" className="rounded-full" />}
        <div><strong>{str(row.name)}</strong><br /><small>{str(row.email)}</small></div></div>,
      displayDate(row.createdAt), displayDate(row.lastActive),
      <span key="status">{row.suspendedAt ? "Suspended" : "Active"}<br /><small>{row.emailVerified ? "Verified" : "Unverified"}</small></span>,
      wallet ? number(wallet.availableBalance) : "—", wallet ? number(wallet.reservedBalance) : "—", wallet ? number(wallet.totalFreeTokens) : "—",
      wallet ? number(wallet.totalPurchasedTokens) : "—", wallet ? number(wallet.totalConsumedTokens) : "—", number(row.totalAnalyses),
      wallet ? money(wallet.totalRechargeAmountInPaise) : "—", displayDate(row.lastAnalysis),
      <Link key="profile" href={"/admin/users/" + id}>View profile</Link>,
    ];
  }
  if (section === "payments") {
    const user = row.user as { id: string; name: string; email: string } | null;
    return [<Link key="order" href={"/admin/payments/" + str(row.orderId)}>{str(row.orderId)}</Link>, str(row.cashfreePaymentId),
      user ? <Link key="user" href={"/admin/users/" + user.id}>{user.name}<br /><small>{user.email}</small></Link> : "—",
      money(row.amountInPaise), number(row.tokenQuantity), str(row.paymentStatus), row.balanceAfter == null ? "Awaiting capture" : "Credited",
      str(row.paymentMethod), displayDate(row.createdAt)];
  }
  if (section === "support") return [<Link href={"/admin/support/" + str(row.id)} key="ticket">{str(row.id)}</Link>,
    <Link href={"/admin/users/" + str(row.userId)} key="account">{str(row.userId)}</Link>, str(row.subject), str(row.status), str(row.priority),
    displayDate(row.createdAt), displayDate(row.updatedAt)];
  return [displayDate(row.createdAt), str(row.actor), str(row.action), str(row.target), str(row.reason), str(row.status),
    <details key="changes"><summary>View changes</summary><p className="meta-line">{str(row.requestId)}</p>
      <pre className="admin-pre">{JSON.stringify({ before: row.before, after: row.after }, null, 2)}</pre></details>];
}

export function RecordList({ section }: { section: "users" | "payments" | "support" | "audit-logs" }) {
  const [query, setQuery] = useState<Query>({});
  const [page, setPage] = useState(1);
  const search = new URLSearchParams(query);
  const { data, error } = useAdminData<Page>(section + "?" + new URLSearchParams({ ...query, page: String(page) }));
  return <section className="panel stack">
    <Filter section={section} submit={(value) => { setQuery(value); setPage(1); }} />
    {["audit-logs", "payments"].includes(section) && <a className="button w-fit" href={"/api/admin/" + section + "/export?" + search}>Download CSV</a>}
    <Result error={error} />{!data && !error && <Loading />}
    {data && <><Table columns={columns[section]} rows={data.rows.map((row) => ({ key: str(row.id ?? row.orderId), cells: listCells(section, row) }))} />
      <PageButtons page={page} total={data.total} limit={data.limit} change={setPage} /></>}
  </section>;
}

type Action = { label: string; path: string; method?: "POST" | "PATCH"; password?: boolean; reason?: boolean; fields?: React.ReactNode;
  body: (form: FormData) => Record<string, unknown>; done?: () => void };
function ActionForm({ label, path, method = "POST", password, reason, fields, body, done }: Action) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ message?: string; error?: string }>({});
  const key = useRef<{ body: string; id: string } | undefined>(undefined);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const input = new FormData(form);
    const action = body(input);
    const data = { ...action, reason: action.reason ?? input.get("reason"), confirmed: input.has("confirm") };
    const fingerprint = JSON.stringify(data);
    if (key.current?.body !== fingerprint) key.current = { body: fingerprint, id: crypto.randomUUID() };
    setBusy(true); setNotice({});
    try {
      await adminFetch(path, method, { ...data, password: input.get("password"), key: action.key ?? key.current.id, requestKey: key.current.id });
      key.current = undefined;
      form.reset();
      setNotice({ message: "Action recorded." }); done?.();
    } catch (error) { setNotice({ error: (error as Error).message }); }
    finally { setBusy(false); }
  }
  return <form className="panel stack" method="post" onSubmit={(event) => void submit(event)}>
    <h2>{label}</h2>{fields}<Confirmation password={password} reason={reason} />
    <button type="submit" className="button primary w-fit" disabled={busy}>{busy ? "Working…" : label}</button><Result {...notice} />
  </form>;
}

export function WalletAdjustment({ userId, done }: { userId?: string; done?: () => void }) {
  return <ActionForm label="Adjust wallet" path="tokens/adjust" done={done} fields={<div className="admin-form-grid">
    <label className="field">User ID<input name="userId" defaultValue={userId} readOnly={!!userId} required pattern="[a-fA-F0-9]{24}" maxLength={24} /></label>
    <label className="field">Operation<select name="action"><option value="credit">Add tokens</option><option value="debit">Deduct tokens</option>
      <option value="promotion">Grant promotional tokens</option></select></label>
    <label className="field">Quantity<input name="quantity" type="number" min={1} max={100000} step={1} required /></label>
  </div>} body={(form) => ({ userId: form.get("userId"), promotional: form.get("action") === "promotion",
    delta: Number(form.get("quantity")) * (form.get("action") === "debit" ? -1 : 1) })} />;
}

type Bulk = { id: string; total: number; count: number; processed: number; confirmed: boolean; expiresAt: string };
export function BulkCredit() {
  const [batch, setBatch] = useState<Bulk>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ message?: string; error?: string }>({});
  const previewKey = useRef<{ fingerprint: string; id: string } | null>(null);
  async function handle(event: React.FormEvent<HTMLFormElement>, preview: boolean) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true); setNotice({});
    try {
      if (preview) {
        const body = { phase: "preview", segment: fields.get("segment"), reason: fields.get("reason"), quantity: Number(fields.get("quantity")),
          userIds: String(fields.get("users") ?? "").split(/[\s,]+/).filter(Boolean) };
        const fingerprint = JSON.stringify(body);
        if (previewKey.current?.fingerprint !== fingerprint) previewKey.current = { fingerprint, id: crypto.randomUUID() };
        setBatch(await adminFetch("tokens/bulk-credit", "POST", { ...body, key: previewKey.current.id }));
      } else if (batch) {
        const confirmation = { phase: "confirm", key: batch.id, confirmed: fields.has("confirm") };
        let next = await adminFetch<Bulk>("tokens/bulk-credit", "POST", { ...confirmation, password: fields.get("password") });
        setBatch(next);
        while (next.processed < next.count) {
          next = await adminFetch<Bulk>("tokens/bulk-credit", "POST", confirmation);
          setBatch(next);
        }
        setNotice({ message: "Promotional credits recorded." });
      }
    } catch (error) { setNotice({ error: (error as Error).message }); }
    finally { setBusy(false); }
  }
  return <section className="panel stack"><h2>Bulk promotional credits</h2>
    <form className="stack" method="post" onSubmit={(event) => void handle(event, true)}>
      <div className="admin-form-grid"><label className="field">Audience<select name="segment">
        <option value="all">All registered users</option><option value="selected">Selected accounts</option>
        <option value="new">Registered in the last 7 days</option><option value="active">Active in the last 30 days</option>
        <option value="zero">Zero token balance</option><option value="never-purchased">Never purchased tokens</option>
      </select></label><label className="field">Tokens per user<input name="quantity" type="number" step={1} min={1} max={100000} required /></label>
      <label className="field">Selected user IDs<textarea name="users" maxLength={15000} /></label>
      <label className="field">Audit reason<input name="reason" required minLength={8} maxLength={500} /></label></div>
      <button className="button w-fit" type="submit" disabled={busy}>{busy ? "Working…" : "Preview credit"}</button>
    </form>
    {batch && <div className="stack"><p className="notice">{number(batch.count)} accounts · {number(batch.total)} tokens · {number(batch.processed)} accounts credited</p>
      {(!batch.confirmed || batch.processed < batch.count) && <form className="stack" method="post" onSubmit={(event) => void handle(event, false)}>
        <Confirmation password reason={false} />
        <button disabled={busy || !batch.count} className="button primary w-fit" type="submit">{busy ? "Distributing…" : batch.confirmed ? "Continue crediting" : "Confirm distribution"}</button>
      </form>}</div>}
    <Result {...notice} />
  </section>;
}

export function UserDetail({ id }: { id: string }) {
  const [tab, setTab] = useState("analyses");
  const [page, setPage] = useState(1);
  const { data, error, reload } = useAdminData<Page & { user: Row; wallet: WalletBalance }>("users/" + id + "?tab=" + tab + "&page=" + page);
  const user = data?.user;
  const wallet = data?.wallet;
  return <div className="stack">
    <Link href="/admin/users" className="button w-fit">Back to users</Link>
    <Result error={error} />{!data && !error && <Loading />}
    {user && wallet && data && <>
      <section className="panel stack"><h2>{str(user.name)}</h2><p>{str(user.email)} · {user.emailVerified ? "Email verified" : "Email unverified"}</p>
        <p className="meta-line">Registered {displayDate(user.createdAt)} · Last active {displayDate(user.lastActiveAt)} · {user.suspendedAt ? "Suspended" : "Active"}</p>
        <p>Wallet · {number(wallet.availableBalance)} available · {number(wallet.reservedBalance)} reserved</p>
        <p className="meta-line">{number(wallet.totalFreeTokens)} welcome · {number(wallet.totalPurchasedTokens)} purchased · {number(wallet.totalConsumedTokens)} used · {money(wallet.totalRechargeAmountInPaise)} recharged</p>
      </section>
      <div className="admin-edit-grid">
        <ActionForm label="Update account access" path={"users/" + id} method="PATCH" done={reload} fields={<label className="field">Operation
          <select name="action">
            <option value={user.suspendedAt ? "reactivate" : "suspend"}>{user.suspendedAt ? "Reactivate" : "Suspend account"}</option>
            <option value={user.analysisRestricted ? "allow-analysis" : "restrict-analysis"}>{user.analysisRestricted ? "Allow analysis" : "Restrict analysis"}</option>
            <option value={user.rechargeRestricted ? "allow-recharge" : "restrict-recharge"}>{user.rechargeRestricted ? "Allow recharge" : "Restrict recharge"}</option>
          </select></label>} body={(form) => ({ action: form.get("action") })} />
        <WalletAdjustment userId={id} done={reload} />
      </div>
      <section className="panel stack"><h2>Account history</h2>
        <label className="field">History type<select value={tab} onChange={(event) => { setTab(event.target.value); setPage(1); }}>
          <option value="analyses">Analyses</option><option value="payments">Payments</option><option value="tokens">Token ledger</option>
        </select></label>
        <Table columns={tab === "analyses" ? ["Analysis", "Status", "Comments", "Date"] : tab === "payments" ?
          ["Order", "Status", "Tokens", "Amount", "Date"] : ["Entry", "Tokens", "Balance", "Reason", "Date"]}
          rows={data.rows.map((row) => ({ key: str(row.id ?? row.orderId), cells: tab === "analyses" ?
            [str(row.title), str(row.status), number(row.totalComments), displayDate(row.createdAt)] : tab === "payments" ?
              [<Link href={"/admin/payments/" + str(row.orderId)} key="order">{str(row.orderId)}</Link>, str(row.paymentStatus), number(row.tokenQuantity), money(row.amountInPaise), displayDate(row.createdAt)] :
              [str(row.transactionType), number(row.tokenQuantity), number(row.balanceAfter), str(row.description), displayDate(row.createdAt)] }))} />
        <PageButtons page={page} total={data.total} limit={data.limit} change={setPage} />
      </section>
    </>}
  </div>;
}

export function PaymentDetail({ id }: { id: string }) {
  const { data, error, reload } = useAdminData<{ payment: Row; user: Row | null; refunds: Row[]; ledger: Row[] }>("payments/" + id);
  const payment = data?.payment;
  const user = data?.user;
  return <div className="stack"><Link className="button w-fit" href="/admin/payments">Back to payments</Link><Result error={error} />
    {!data && !error && <Loading />}
    {data && payment && <>
      <section className="panel stack"><h2>{str(payment.orderId)}</h2>
        <p>{str(payment.paymentStatus)} · {money(payment.amountInPaise)} · {number(payment.tokenQuantity)} tokens</p>
        {user && <Link href={"/admin/users/" + str(user.id)}>{str(user.name)} · {str(user.email)}</Link>}
        <p className="meta-line">Cashfree payment {str(payment.cashfreePaymentId)} · {str(payment.paymentMethod)} · {displayDate(payment.createdAt)}</p>
        <p className="meta-line">Refunded {money(payment.refundedAmountInPaise)} · {number(payment.availableTokens)} order tokens available · Verified {displayDate(payment.lastVerifiedAt)}</p>
        {!!payment.refundedAmountInPaise && <p className="meta-line">{number(Math.max(0,
          Math.floor(Number(payment.refundedAmountInPaise) * Number(payment.tokenQuantity) / Number(payment.amountInPaise)) * Number(payment.creditMultiplier ?? 1) - Number(payment.revokedTokens)))} refunded tokens unrecovered</p>}
        {payment.quote != null && <details><summary>Original price and package</summary><pre className="admin-pre">{JSON.stringify(payment.quote, null, 2)}</pre></details>}
      </section>
      <div className="admin-edit-grid">
        <ActionForm label="Verify with Cashfree" path={"payments/" + id + "/reconcile"} reason={false} done={reload} body={() => ({})} />
        {payment.paymentStatus === "SUCCESS" && !data.refunds.some((item) => ["PENDING", "REQUESTED"].includes(str(item.status))) && <ActionForm label="Request a Cashfree refund" path={"payments/" + id + "/refund"} password done={reload}
          fields={<label className="field">Refund amount (paise)<input name="paise" type="number" required min={1} max={Number(payment.amountInPaise) - Number(payment.refundedAmountInPaise)} /></label>}
          body={(form) => ({ paise: Number(form.get("paise")) })} />}
      </div>
      <section className="panel stack"><h2>Token credit records</h2><Table columns={["Entry", "Tokens", "Balance", "Timestamp"]} rows={data.ledger.map((row) => ({
        key: str(row.id), cells: [str(row.transactionType), number(row.tokenQuantity), number(row.balanceAfter), displayDate(row.createdAt)],
      }))} /></section>
      {data.refunds.filter((row) => row.status === "REQUESTED").map((row) =>
        <ActionForm key={str(row.id)} label="Retry pending refund request" path={"payments/" + id + "/refund"} reason={false} password done={reload}
          fields={<p className="meta-line">{money(row.amountInPaise)} · {str(row.reason)}</p>}
          body={() => ({ key: row.id, paise: row.amountInPaise, reason: row.reason })} />)}
      <section className="panel stack"><h2>Refund requests</h2><Table columns={["Reference", "Amount", "Status", "Reason", "Timestamp"]} rows={data.refunds.map((row) => ({
        key: str(row.id), cells: [str(row.id), money(row.amountInPaise), str(row.status), str(row.reason), displayDate(row.createdAt)],
      }))} /></section>
    </>}
  </div>;
}

export function SupportDetail({ id }: { id: string }) {
  const { data, error, reload } = useAdminData<Row>("support/" + id);
  return <div className="stack"><Link href="/admin/support" className="button w-fit">Back to tickets</Link><Result error={error} />
    {!data && !error && <Loading />}
    {data && <><section className="panel stack"><h2>{str(data.subject)}</h2><p className="whitespace-pre-wrap">{str(data.description)}</p>
      <Link href={"/admin/users/" + str(data.userId)}>{str(data.userId)}</Link>
      <p className="meta-line">Analysis {str(data.analysisId)} · Order {str(data.orderId)} · {displayDate(data.createdAt)}</p>
      {(data.messages as Row[] ?? []).map((message, index) => <article key={index} className="panel">
        <p className="meta-line">{message.role === "support" ? "Support" : "Customer"} · {displayDate(message.at)}</p>
        <p className="whitespace-pre-wrap">{str(message.text)}</p>
      </article>)}</section>
      <ActionForm label="Save ticket update" path={"support/" + id} method="PATCH" done={reload}
        fields={<div className="admin-form-grid"><label className="field">Status<select name="status" defaultValue={str(data.status)}>
          {statuses.map((status) => <option key={status}>{status}</option>)}</select></label>
          <label className="field">Priority<select name="priority" defaultValue={str(data.priority)}>
            {["LOW", "NORMAL", "HIGH", "URGENT"].map((priority) => <option key={priority}>{priority}</option>)}</select></label>
          <label className="field">Reply<textarea name="message" maxLength={3000} /></label>
        </div>} body={(form) => ({ status: form.get("status"), priority: form.get("priority"), message: form.get("message") })} />
    </>}
  </div>;
}

