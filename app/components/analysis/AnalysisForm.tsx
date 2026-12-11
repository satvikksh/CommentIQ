"use client";

import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { ArrowRight, Link2, Search, Video, X } from "lucide-react";
import { DEFAULT_GUEST_ATTEMPTS, defaultOptions, insightOptions, type JobProgress } from "@/lib/analysis-contract";

import { walletChangedEvent, type WalletBalance } from "@/lib/billing-contract";

type VideoPreview = { id: string; title: string; thumbnail: string | null; channelTitle: string; comments: number | null };
type Usage = { enabled: boolean; guestEnabled: boolean; registration: boolean; recharge: boolean; categorization: boolean; sentiment: boolean; summary: boolean; cost: number; limit: number; min: number; max: number; default: number; replies: boolean; remaining: number | null; reserved: number; wallet?: WalletBalance; recent: { id: string; title: string | null }[] };

export default function AnalysisForm({ compact = false, defaults = defaultOptions, cta = "" }: { compact?: boolean; defaults?: string[]; cta?: string }) {
  const router = useRouter();
  const urlId = useId();
  const [usage, setUsage] = useState<Usage | null>(null);
  const [url, setUrl] = useState("");
  const [limit, setLimit] = useState("");
  const [replies, setReplies] = useState(false);
  const [modules, setModules] = useState(defaults);
  const [preview, setPreview] = useState<VideoPreview | null>(null);
  const [pending, setPending] = useState("");
  const [message, setMessage] = useState("");
  const [usageError, setUsageError] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const tokenDialog = useRef<HTMLDialogElement>(null);
  const requestKey = useRef<{ body: string; key: string } | null>(null);
  const submitting = useRef(false);
  const ready = usage !== null || usageError;
  const noGuest = usage?.remaining !== null && usage?.guestEnabled === false;
  const insufficient = !!usage?.wallet && usage.wallet.availableBalance < usage.cost;

  useEffect(() => {
    const control = new AbortController();
    fetch("/api/analyze", { signal: control.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        setUsage(await response.json());
      })
      .catch(() => { if (!control.signal.aborted) setUsageError(true); });
    const timer = !compact ? setTimeout(() => {
      try {
        const preset = JSON.parse(localStorage.getItem("commentiq-analysis-preset") ?? "null");
        if (Array.isArray(preset)) setModules([...new Set(["sentiment", "categories", ...preset.filter((option) => typeof option === "string" && Object.hasOwn(insightOptions, option))])]);
      } catch { /* Browser storage is optional. */ }
    }, 0) : null;
    return () => { control.abort(); if (timer) clearTimeout(timer); };
  }, [compact]);

  async function start(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !ready) return;
    if (usage?.enabled === false) return;
    if (noGuest || usage?.remaining === 0) { dialog.current?.showModal(); return; }
    if (insufficient) { tokenDialog.current?.showModal(); return; }
    submitting.current = true;
    setPending("start");
    setMessage("");
    const body = JSON.stringify({ url, ...(limit && { maxResults: Number(limit) }), includeReplies: usage?.replies === false ? false : replies, options: modules });
    try {
      if (requestKey.current?.body !== body) requestKey.current = { body, key: crypto.randomUUID() };
      const options = { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey.current.key }, body };
      let response = await fetch("/api/analyze", options);
      if (response.status === 428) response = await fetch("/api/analyze", options);
      const data = await response.json();
      if (data.code === "ANONYMOUS_LIMIT_REACHED" || data.code === "GUEST_DISABLED") {
        setUsage((current) => current ? { ...current, remaining: 0, guestEnabled: data.code !== "GUEST_DISABLED" } : current);
        dialog.current?.showModal();
        return;
      }
      if (data.code === "INSUFFICIENT_TOKENS") {
        tokenDialog.current?.showModal();
        window.dispatchEvent(new Event(walletChangedEvent));
        return;
      }
      if (!response.ok || !data.job) throw new Error(data.error ?? "The analysis could not start.");
      const job = data.job as JobProgress;
      window.dispatchEvent(new Event(walletChangedEvent));
      router.push("/processing?jobId=" + encodeURIComponent(job.id));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The analysis could not start.");
    } finally {
      submitting.current = false;
      setPending("");
    }
  }

  async function previewVideo() {
    setPending("preview");
    setMessage("");
    try {
      const response = await fetch("/api/youtube/video", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? "Could not preview this video.");
      setPreview(payload.data);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not preview this video."); }
    finally { setPending(""); }
  }

  function savePreset() {
    try {
      localStorage.setItem("commentiq-analysis-preset", JSON.stringify(modules));
      setMessage("Preset saved on this device.");
    } catch { setMessage("Could not save the preset in this browser."); }
  }

  return <div className={compact ? "hero-form stack gap-2" : "stack"}>
    <form className={compact ? "stack gap-2" : "panel stack"} onSubmit={start}>
      <div className="field">
        <label htmlFor={urlId} className="flex items-center gap-2"><Link2 size={15} aria-hidden="true" /> YouTube video link</label>
        <div className="inline-form">
          <input id={urlId} type="text" value={url} onChange={(event) => { setUrl(event.target.value); setPreview(null); }} placeholder="https://youtube.com/watch?v=…" required maxLength={2048} autoCapitalize="off" spellCheck={false} />
          {compact && <button className="button primary" type="submit" disabled={Boolean(pending) || !ready || usage?.enabled === false}>{pending ? "Starting…" : (cta || "Analyze comments")} <ArrowRight size={16} /></button>}
        </div>
      </div>
      {!compact && <>
        <div className="flex flex-wrap items-end gap-4">
          <label className="field">Maximum comments<input type="number" min={usage?.min ?? 1} max={usage?.max ?? 1000} required value={limit || usage?.default || 100} onChange={(event) => setLimit(event.target.value)} /></label>
          {usage?.replies !== false && <label className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" checked={replies} onChange={(event) => setReplies(event.target.checked)} /> Include public replies</label>}
        </div>
        <details>
          <summary className="font-semibold text-sm">Analysis options</summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">{Object.entries(insightOptions).filter(([key]) => key === "sentiment" ? usage?.sentiment !== false : key === "categories" ? usage?.categorization !== false : key === "language" || usage?.summary !== false).map(([key, title]) =>
            <label className="flex gap-2 items-center text-sm" key={key}><input type="checkbox" checked={modules.includes(key)}
              disabled={key === "sentiment" || key === "categories"}
              onChange={(event) => setModules(event.target.checked ? [...modules, key] : modules.filter((item) => item !== key))} /> {title}{(key === "sentiment" || key === "categories") && <span className="muted text-xs">Always included</span>}</label>
          )}</div>
          <button type="button" className="button mt-3" onClick={savePreset}>Save preset</button>
        </details>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="button primary" disabled={Boolean(pending) || !ready || usage?.enabled === false}>{pending === "start" ? "Starting…" : (cta || "Analyze comments")} <ArrowRight size={16} /></button>
          <button type="button" className="button" onClick={previewVideo} disabled={Boolean(pending) || !url.trim() || insufficient || noGuest || usage?.enabled === false}><Search size={16} /> {pending === "preview" ? "Loading…" : "Preview video"}</button>
        </div>
        {preview && <div className="flex flex-wrap gap-3 items-center">
          {preview.thumbnail && <Image src={preview.thumbnail} alt="" width={144} height={81} className="rounded max-w-full" />}
          <div className="stack gap-1"><strong>{preview.title}</strong><p className="meta-line">{preview.channelTitle} · {preview.comments?.toLocaleString() ?? "Unknown"} YouTube comments</p></div>
        </div>}
      </>}
    </form>
    <div className="meta-line">
      {usage?.enabled === false ? <span>Analysis is currently unavailable.</span> : noGuest ? <span>Sign in to start an analysis.</span> :
        usage?.wallet ? <span>Analysis cost · {usage.cost} {usage.cost === 1 ? "token" : "tokens"} · {usage.wallet.availableBalance.toLocaleString("en-IN")} available
        {!insufficient && " · " + (usage.wallet.availableBalance - usage.cost).toLocaleString("en-IN") + " after a successful new analysis"}</span> : usage?.remaining === null ? <span>Analyses are saved to your workspace.</span> : usage ?
        <span>{usage.remaining} of {usage.limit} free analyses remaining{usage.reserved ? " · " + usage.reserved + " in progress" : ""}</span> :
        <span>{usageError ? "Guest availability will be checked when you start." : "Checking free analyses…"}</span>}
      {compact && <Link className="text-link" href="/analyze">Analysis options <span aria-hidden="true">↗</span></Link>}
    </div>
    {message && <p className={"notice" + (message.startsWith("Preset saved") ? "" : " danger")} role="status">{message}</p>}
    {usage?.recent.length ? <details className={compact ? "text-sm" : "panel text-sm"}><summary className="font-semibold">Recent guest analyses</summary>
      <ul className="stack gap-2 mt-2">{usage.recent.map((item) => <li key={item.id}><Link className="text-link" href={"/results?analysisId=" + item.id}>{item.title ?? "YouTube analysis"}</Link></li>)}</ul>
    </details> : null}
    <dialog className="panel modal" ref={dialog} aria-labelledby="quota-message">
      <div className="stack">
        <div className="flex items-center justify-between">
          <span className="preview-icon"><Video size={18} /></span>
          <button type="button" className="button icon" aria-label="Close" onClick={() => dialog.current?.close()}><X size={18} /></button>
        </div>
        <h2 id="quota-message">{noGuest ? "Sign in to analyze a video" : "You’ve used your " + (usage?.limit ?? DEFAULT_GUEST_ATTEMPTS) + " free analyses"}</h2>
        <p className="muted">Create a free account or log in to continue analyzing YouTube comments and access your analysis history.</p>
        <div className="flex flex-wrap gap-2">{usage?.registration !== false && <Link href="/register?callbackUrl=/analyze" className="button primary">Create free account</Link>}<Link href="/login?callbackUrl=/analyze" className="button">Log in</Link></div>
      </div>
    </dialog>
    <dialog className="panel modal" ref={tokenDialog} aria-labelledby="token-quota-message">
      <div className="stack">
        <h2 id="token-quota-message">You&apos;re out of tokens</h2>
        <p className="muted">This analysis requires {usage?.cost ?? 1} {usage?.cost === 1 ? "token" : "tokens"}.</p>
        <p className="meta-line">Current balance · {usage?.wallet?.availableBalance ?? 0} tokens</p>
        <div className="flex flex-wrap gap-2">{usage?.recharge !== false && <Link className="button primary" href="/recharge">Recharge tokens</Link>}
          <button className="button" type="button" onClick={() => tokenDialog.current?.close()}>Cancel</button></div>
      </div>
    </dialog>
  </div>;
}
