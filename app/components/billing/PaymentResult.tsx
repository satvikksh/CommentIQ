"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CheckCircle2, Clock3, ReceiptText } from "lucide-react";
import { formatRupees, walletChangedEvent, type WalletBalance } from "@/lib/billing-contract";
import { ResumeCheckout } from "./Checkout";

type Payment = {
  orderId: string; tokenQuantity: number; amountInPaise: number; paymentStatus: string; paymentMethod: string | null;
  cashfreePaymentId: string | null; failureReason: string | null; createdAt: Date; paidAt: Date | string | null;
  balanceBefore: number | null; balanceAfter: number | null; refundedAmountInPaise: number;
};

export default function PaymentResult({ initial, checkoutEnabled, initialBalance }: {
  initial: Payment; checkoutEnabled: boolean; initialBalance: number;
}) {
  const [payment, setPayment] = useState(initial);
  const [balance, setBalance] = useState(initialBalance);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [run, setRun] = useState(0);

  useEffect(() => {
    if (initial.paymentStatus !== "PENDING" && run === 0) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let tries = 0;
    async function poll() {
      tries++;
      setPending(true);
      try {
        const response = await fetch("/api/payments/verify", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orderId: initial.orderId }), signal: controller.signal,
        });
        const payload = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) throw new Error(payload.error ?? "Unable to verify payment.");
        const next = payload.data.payment as Payment;
        const wallet = payload.data.wallet as WalletBalance;
        setPayment(next);
        setBalance(wallet.availableBalance);
        setMessage("");
        if (next.paymentStatus !== "PENDING") {
          window.dispatchEvent(new Event(walletChangedEvent));
          return;
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        setMessage(error instanceof Error ? error.message : "Unable to verify payment.");
      } finally {
        if (!controller.signal.aborted) setPending(false);
      }
      if (tries < 7) timer = setTimeout(() => void poll(), 4500);
    }
    timer = setTimeout(() => void poll(), 0);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [initial.orderId, initial.paymentStatus, run]);

  const success = payment.paymentStatus === "SUCCESS";
  const refunded = payment.paymentStatus === "REFUNDED";
  const waiting = payment.paymentStatus === "PENDING";
  const Icon = success ? CheckCircle2 : waiting ? Clock3 : ReceiptText;
  const date = payment.paidAt ? new Date(payment.paidAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "—";
  return <section className="panel stack">
    <Icon size={30} className={success ? "text-[var(--positive)]" : "accent-text"} aria-hidden />
    <h1>{success ? "Payment successful" : refunded ? "Payment refunded" : waiting ? "Payment verification" : "Payment " + payment.paymentStatus.toLowerCase()}</h1>
    <p className="muted" role="status">{success ? payment.tokenQuantity.toLocaleString("en-IN") + " tokens were credited to your wallet." :
      refunded ? "Cashfree confirmed the refund." : payment.failureReason ??
      (waiting ? "We’re checking Cashfree for confirmation. You can come back to this order later." : "You can start a new recharge from your wallet.")}</p>
    <dl className="stats-grid">
      <div className="stat-box"><dt className="meta-line">{payment.paidAt ? "Amount paid" : "Order amount"}</dt><dd className="stat-value">{formatRupees(payment.amountInPaise)}</dd></div>
      <div className="stat-box"><dt className="meta-line">Order tokens</dt><dd className="stat-value">{payment.tokenQuantity.toLocaleString("en-IN")}</dd></div>
      <div className="stat-box"><dt className="meta-line">Available now</dt><dd className="stat-value">{balance.toLocaleString("en-IN")}</dd></div>
      {payment.refundedAmountInPaise > 0 && <div className="stat-box"><dt className="meta-line">Refunded</dt><dd className="stat-value">{formatRupees(payment.refundedAmountInPaise)}</dd></div>}
    </dl>
    <dl className="text-sm stack gap-1">
      <div className="list-row"><dt>Order ID</dt><dd className="break-all">{payment.orderId}</dd></div>
      {payment.cashfreePaymentId && <div className="list-row"><dt>Cashfree payment ID</dt><dd>{payment.cashfreePaymentId}</dd></div>}
      {payment.paidAt && <div className="list-row"><dt>Payment date</dt><dd>{date}</dd></div>}
      {payment.paymentMethod && <div className="list-row"><dt>Payment method</dt><dd>{payment.paymentMethod}</dd></div>}
      {payment.balanceBefore !== null && <div className="list-row"><dt>Balance at credit</dt><dd>{payment.balanceBefore} → {payment.balanceAfter} tokens</dd></div>}
    </dl>
    {message && <p className="notice danger" role="alert">{message}</p>}
    {waiting && <ResumeCheckout orderId={payment.orderId} enabled={checkoutEnabled} />}
    <div className="flex flex-wrap gap-2">
      {success && <Link href="/analyze" className="button primary">Continue analyzing</Link>}
      {!waiting && !success && <><Link href="/recharge#packages" className="button primary">Retry payment</Link><Link href="/dashboard" className="button">Return to dashboard</Link></>}
      <Link href="/recharge/history" className="button">View transaction history</Link>
      {(waiting || success) && <button className="button" type="button" onClick={() => setRun(run + 1)} disabled={pending}>{pending ? "Checking…" : "Check status"}</button>}
    </div>
  </section>;
}
