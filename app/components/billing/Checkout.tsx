"use client";

import Script from "next/script";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowUpRight, ShieldCheck } from "lucide-react";
import { quoteAmount } from "@/lib/recharge-quote";
import { formatRupees } from "@/lib/billing-contract";

type CashfreeMode = "sandbox" | "production";
type CashfreeFactory = (settings: { mode: CashfreeMode }) => {
  checkout: (options: { paymentSessionId: string; redirectTarget: "_self" }) => Promise<{ error?: unknown } | undefined>;
};
const factory = () => (window as Window & { Cashfree?: CashfreeFactory }).Cashfree;

function useCheckout() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);
  const script = <Script src="https://sdk.cashfree.com/js/v3/cashfree.js" strategy="afterInteractive"
    onReady={() => setReady(Boolean(factory()))} onError={() => setError("Cashfree checkout could not load. Reload the page to try again.")} />;
  async function launch(body: object) {
    if (running.current) return;
    const cashfree = factory();
    if (!cashfree) { setError("Cashfree checkout is still loading."); return; }
    running.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/payments/create-order", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const payload = await response.json();
      const orderId = payload.data?.payment?.orderId ?? payload.orderId;
      if (orderId && (!response.ok || !payload.data.paymentSessionId)) {
        router.push("/recharge/result?order_id=" + encodeURIComponent(orderId));
        return;
      }
      if (!response.ok) throw new Error(payload.error ?? "Checkout could not be opened.");
      const { mode, paymentSessionId } = payload.data;
      const result = await cashfree({ mode }).checkout({ paymentSessionId, redirectTarget: "_self" });
      if (result?.error) {
        setError("Cashfree checkout could not open. Resume the saved order to try again.");
        router.push("/recharge/result?order_id=" + encodeURIComponent(orderId));
      }
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "Checkout could not be opened.");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { script, launch, ready, busy, error };
}

export function RechargeShop({ packages, minTokens, maxTokens, minPaise, maxPaise, pricePerTokenPaise, enabled,
  customEnabled, customDiscount, customBonus, discountFrom, commentsPerToken = 100, message: maintenanceMessage }: {
  packages: { id: string; name: string; description: string; quantity: number; amountInPaise: number; enabled: boolean; bonus: number; featured: boolean }[];
  minTokens: number; maxTokens: number; minPaise: number; maxPaise: number; pricePerTokenPaise: number; enabled: boolean;
  customEnabled: boolean; customDiscount: number; customBonus: number; discountFrom: number; commentsPerToken?: number; message: string;
}) {
  const checkout = useCheckout();
  const [quantity, setQuantity] = useState("");
  const [phone, setPhone] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const phoneField = useRef<HTMLInputElement>(null);
  const key = useRef<{ fingerprint: string; value: string } | null>(null);
  const amount = Number(quantity);
  const validQuantity = /^\d+$/.test(quantity) && Number.isSafeInteger(amount) && amount >= minTokens && amount <= maxTokens;
  const validPhone = /^(?:\+91[ -]?)?[6-9][0-9]{9}$/.test(phone.trim());
  const selectedPackage = packages.find(({ id }) => id === selected);
  const customPrice = validQuantity ? quoteAmount(amount, pricePerTokenPaise, amount >= discountFrom ? customDiscount : 0) : 0;
  const validCustom = customEnabled && validQuantity && customPrice >= minPaise && customPrice <= maxPaise;
  const tokens = selectedPackage ? selectedPackage.quantity + selectedPackage.bonus : validCustom ? amount + customBonus : null;
  const total = selectedPackage?.amountInPaise ?? customPrice;
  const message = !enabled ? maintenanceMessage || "Checkout is currently unavailable." : checkout.error || maintenanceMessage;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tokens || !validPhone || !enabled || !checkout.ready) return;
    const fingerprint = (selected ?? amount) + ":" + phone.trim();
    if (key.current?.fingerprint !== fingerprint) key.current = { fingerprint, value: crypto.randomUUID() };
    await checkout.launch({ ...(selectedPackage ? { packageId: selectedPackage.id } : { tokenQuantity: amount }), phone, requestKey: key.current.value });
  }

  return <section id="packages" className="stack">
    {enabled && checkout.script}
    <div className="flex items-end justify-between flex-wrap gap-2">
      <div className="stack gap-1"><h2>Recharge packages</h2><p className="muted">One token costs {formatRupees(pricePerTokenPaise)}. Analysis costs depend on comments processed, the conversion rate ({commentsPerToken} comments per token), and the selected mode.</p></div>
      <span className="meta-line"><ShieldCheck size={17} className="accent-text" aria-hidden /> Cashfree hosted checkout</span>
    </div>
    <div className="grid gap-3 md:grid-cols-3">{packages.map((item) => <article className="panel stack" key={item.id}>
      <h3>{item.name}{item.featured && <span className="pill ml-2">Featured</span>}</h3><p className="stat-value">{formatRupees(item.amountInPaise)}</p>
      <p className="muted">{item.quantity.toLocaleString("en-IN")} tokens{item.bonus ? " + " + item.bonus + " bonus" : ""}</p>{item.description && <p className="muted">{item.description}</p>}
      <button className="button" type="button" aria-pressed={selected === item.id} disabled={!item.enabled || !enabled || checkout.busy}
        onClick={() => { setSelected(item.id); phoneField.current?.focus(); }}>{selected === item.id ? "Selected" : "Recharge now"}</button>
    </article>)}</div>
    <form method="post" onSubmit={submit} className="panel stack">
      <h3>Checkout details</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        {customEnabled && <label className="field">Custom token quantity<input type="text" inputMode="numeric" value={quantity} maxLength={10}
          onChange={(event) => { setQuantity(event.target.value); setSelected(null); }} placeholder={minTokens + "–" + maxTokens} /></label>}
        <label className="field">Mobile number<input ref={phoneField} type="tel" autoComplete="tel" required maxLength={15}
          value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+91" /></label>
      </div>
      {customEnabled && selected === null && quantity && !validQuantity && <p className="meta-line">Enter {minTokens.toLocaleString("en-IN")} to {maxTokens.toLocaleString("en-IN")} whole tokens.</p>}
      {customEnabled && selected === null && validQuantity && !validCustom && <p className="meta-line">This amount is outside the checkout limits.</p>}
      {tokens && <p className="meta-line" role="status">{tokens.toLocaleString("en-IN")} tokens · {formatRupees(total)}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button className="button primary" disabled={!enabled || !checkout.ready || checkout.busy || !tokens || !validPhone} type="submit">
          {checkout.busy ? "Opening checkout…" : "Proceed to payment"} <ArrowUpRight size={16} aria-hidden />
        </button>
        <p className="meta-line">Payment details are entered on Cashfree.</p>
      </div>
      {message && <p className="notice" role="status">{message}</p>}
    </form>
  </section>;
}

export function ResumeCheckout({ orderId, enabled }: { orderId: string; enabled: boolean }) {
  const checkout = useCheckout();
  return <div className="stack gap-2">
    {enabled && checkout.script}
    <div className="flex flex-wrap gap-2">
      <button className="button primary" type="button" disabled={!enabled || !checkout.ready || checkout.busy}
        onClick={() => void checkout.launch({ orderId })}>{checkout.busy ? "Opening checkout…" : "Retry this payment"}</button>
      <Link className="button" href="/dashboard">Return to dashboard</Link>
    </div>
    {checkout.error && <p className="notice danger" role="alert">{checkout.error}</p>}
  </div>;
}
