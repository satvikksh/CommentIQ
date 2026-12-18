"use client";

import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { ArrowRight, Link2, Search, Video, X } from "lucide-react";
import { DEFAULT_GUEST_ATTEMPTS, defaultOptions, type JobProgress } from "@/lib/analysis-contract";

import { analysisModes, calculateTokens, defaultTokenRates, modeDetails, rateForMode, type AnalysisMode, type TokenRates, type TokenRateSnapshot } from "@/lib/token-contract";
import { walletChangedEvent, type WalletBalance } from "@/lib/billing-contract";

type VideoPreview = { id: string; title: string; thumbnail: string | null; channelTitle: string; publishedAt: string; comments: number | null };
type Usage = { enabled: boolean; guestEnabled: boolean; registration: boolean; recharge: boolean; categorization: boolean; sentiment: boolean; summary: boolean; rates: TokenRates; limit: number; min: number; max: number; default: number; replies: boolean; remaining: number | null; reserved: number; wallet?: WalletBalance; recent: { id: string; title: string | null }[] };
type Quote = { count: number; mode: AnalysisMode; required: number; rate: TokenRateSnapshot; wallet: WalletBalance };

export default function AnalysisForm({ compact = false, defaults = defaultOptions, cta = "", initialUrl = "" }: { compact?: boolean; defaults?: string[]; cta?: string; initialUrl?: string }) {
  const router = useRouter();
  const urlId = useId();
  const [usage, setUsage] = useState<Usage | null>(null);
  const [url, setUrl] = useState(initialUrl);
  const [limit, setLimit] = useState("");
  const [replies, setReplies] = useState(false);
  const [mode, setMode] = useState<AnalysisMode>("basic");
  const [fresh, setFresh] = useState(false);
  const [quote, setQuote] = useState<Quote>();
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
  const maximum = Math.min(usage?.max ?? 100000, preview?.comments ?? Infinity);
  const selected = Math.min(Number(limit || usage?.default || 100), maximum);
  const rates = usage?.rates ?? defaultTokenRates;
  const currentQuote = quote?.count === selected && quote.mode === mode ? quote : undefined;
  const rate = rateForMode(rates, mode);
  const estimate = currentQuote?.required ?? (Number.isSafeInteger(selected) && selected >= 0 ? calculateTokens(selected, rate) : 0);
  const wallet = currentQuote?.wallet ?? usage?.wallet;
  const insufficient = !!wallet && wallet.availableBalance < estimate;
  const migrationRequired = !!wallet?.migrationRequired;
  const hasWallet = Boolean(usage?.wallet);

  useEffect(() => {
    if (compact || !hasWallet || !Number.isSafeInteger(selected) || selected < 0) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void fetch("/api/tokens/estimate", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ count: selected, mode }), signal: controller.signal }).then(async (response) => {
        if (response.ok && !controller.signal.aborted) {
          const payload = await response.json();
          if (!controller.signal.aborted) setQuote(payload.data);
        }
      }).catch(() => {});
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [compact, hasWallet, selected, mode, rate.commentsPerToken, rate.multiplier, rate.minimumAnalysisTokens]);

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
        if (analysisModes.includes(preset)) setMode(preset);
        else if (Array.isArray(preset)) setMode("deep");
      } catch { /* Browser storage is optional. */ }
    }, 0) : null;
    return () => { control.abort(); if (timer) clearTimeout(timer); };
  }, [compact]);

  async function start(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !ready) return;
    if (usage?.enabled === false) return;
    if (noGuest || usage?.remaining === 0) { dialog.current?.showModal(); return; }
    if (compact && usage?.wallet) { router.push("/analyze?url=" + encodeURIComponent(url)); return; }
    if (!compact && !preview) { await previewVideo(); return; }
    if (insufficient || migrationRequired) { tokenDialog.current?.showModal(); return; }
    submitting.current = true;
    setPending("start");
    setMessage("");
    const body = JSON.stringify({ url, ...(!compact && { maxResults: selected, mode, fresh,
      ...(usage?.wallet && { maxApprovedTokens: estimate }) }), includeReplies: usage?.replies === false ? false : replies, options: defaults });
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
      if (data.code === "PRICE_CHANGED") {
        setQuote(undefined);
        const refreshed = await fetch("/api/analyze", { cache: "no-store" });
        if (refreshed.ok) setUsage(await refreshed.json());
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
      if (typeof payload.data.comments === "number") setLimit((current) => String(Math.min(Number(current || usage?.default || 100), payload.data.comments, usage?.max ?? 100000)));
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not preview this video."); }
    finally { setPending(""); }
  }

  function savePreset() {
    try {
      localStorage.setItem("commentiq-analysis-preset", JSON.stringify(mode));
      setMessage("Preset saved on this device.");
    } catch { setMessage("Could not save the preset in this browser."); }
  }

  return <div className={compact ? "hero-form stack gap-2" : "stack"}>
    <form className={compact ? "stack gap-2" : "panel stack"} onSubmit={start}>
      <div className="field">
        <label htmlFor={urlId} className="flex items-center gap-2"><Link2 size={15} aria-hidden="true" /> YouTube video link</label>
        <div className="inline-form">
          <input id={urlId} type="text" value={url} disabled={Boolean(pending)} onChange={(event) => { setUrl(event.target.value); setPreview(null); }} placeholder="https://youtube.com/watch?v=…" required maxLength={2048} autoCapitalize="off" spellCheck={false} />
          {compact && <button className="button primary" type="submit" disabled={Boolean(pending) || !ready || usage?.enabled === false}>{pending ? "Starting…" : (cta || "Analyze comments")} <ArrowRight size={16} /></button>}
        </div>
      </div>
      {!compact && <>
        <div className="flex flex-wrap items-end gap-4">
          <label className="field">Comment limit<select value={limit === "" ? "" : [100, 500, 1000, 5000, 10000].includes(Number(limit)) ? limit : "custom"}
            onChange={(event) => setLimit(event.target.value === "all" ? String(maximum) : event.target.value === "custom" ? String(selected) : event.target.value)}>
            <option value="">Default ({usage?.default ?? 100})</option>
            {[100, 500, 1000, 5000, 10000].map((count) => <option key={count} value={count} disabled={count > maximum || count < (usage?.min ?? 1)}>{count.toLocaleString()} comments</option>)}
            <option value="all" disabled={!preview || preview.comments === null || preview.comments > (usage?.max ?? 100000)}>All available comments</option>
            <option value="custom">Custom count</option>
          </select></label>
          <label className="field">Selected comments<input type="number" min={Math.min(usage?.min ?? 1, maximum)} max={maximum} required value={limit || selected} onChange={(event) => setLimit(event.target.value)} /></label>
          {usage?.replies !== false && <label className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" checked={replies} onChange={(event) => setReplies(event.target.checked)} /> Include public replies</label>}
        </div>
        <fieldset className="stack gap-2">
          <legend className="font-semibold">Analysis mode</legend>
          {analysisModes.map((item) => <label className="panel flex items-start gap-3" key={item}>
            <input type="radio" name={urlId + "-mode"} checked={mode === item} onChange={() => setMode(item)} />
            <span className="stack gap-1"><strong>{modeDetails[item].label} · {rateForMode(rates, item).multiplier}×</strong><span className="muted text-sm">{modeDetails[item].description}</span></span>
          </label>)}
          <button type="button" className="button w-fit" onClick={savePreset}>Save preset</button>
        </fieldset>
        {wallet && <section className="panel stack gap-2" aria-live="polite">
          <h2>Analysis cost estimate</h2>
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <dt>Video comments</dt><dd>{preview?.comments?.toLocaleString() ?? "Preview video to check"}</dd>
            <dt>Selected comments</dt><dd>{selected.toLocaleString()}</dd>
            <dt>Analysis mode</dt><dd>{modeDetails[mode].label}</dd>
            <dt>Multiplier</dt><dd>{(currentQuote?.rate ?? rate).multiplier}×</dd>
            <dt>Required tokens</dt><dd className="font-semibold">{estimate.toLocaleString()}</dd>
            <dt>Available tokens</dt><dd>{wallet.availableBalance.toLocaleString()}</dd>
            <dt>Remaining tokens</dt><dd>{Math.max(0, wallet.availableBalance - estimate).toLocaleString()}</dd>
          </dl>
          {migrationRequired ? <p className="notice danger">Your existing balance needs an administrator-approved conversion. <Link href="/support" className="text-link">Contact support</Link>.</p> :
            insufficient && <p className="notice danger">Reduce the comment count or choose a cheaper mode. <Link href="/recharge" className="text-link">Buy more tokens</Link> or <Link href="/tokens/usage#plans" className="text-link">upgrade your plan</Link>.</p>}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={fresh} onChange={(event) => setFresh(event.target.checked)} /> Request a fresh analysis even if a cached report exists</label>
          <p className="meta-line">Only successfully analyzed comments are charged. Cached reports are free.</p>
        </section>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="button primary" disabled={Boolean(pending) || !ready || usage?.enabled === false || insufficient || migrationRequired || selected < 1}>{pending === "start" ? "Starting…" : usage?.wallet ? "Analyze Video — " + estimate + " Tokens" : (cta || "Analyze comments")} <ArrowRight size={16} /></button>
          <button type="button" className="button" onClick={previewVideo} disabled={Boolean(pending) || !url.trim() || noGuest || usage?.enabled === false}><Search size={16} /> {pending === "preview" ? "Loading…" : "Preview video"}</button>
        </div>
        {preview && <div className="flex flex-wrap gap-3 items-center">
          {preview.thumbnail && <Image src={preview.thumbnail} alt="" width={144} height={81} className="rounded max-w-full" />}
          <div className="stack gap-1"><strong>{preview.title}</strong><p className="meta-line">{preview.channelTitle} · {preview.comments?.toLocaleString() ?? "Unknown"} YouTube comments · {preview.publishedAt?.slice(0, 10)} · {preview.id}</p></div>
        </div>}
      </>}
    </form>
    <div className="meta-line">
      {usage?.enabled === false ? <span>Analysis is currently unavailable.</span> : noGuest ? <span>Sign in to start an analysis.</span> :
        usage?.wallet ? <span>{usage.wallet.availableBalance.toLocaleString("en-IN")} tokens available{compact && " · Estimate your analysis on the next page"}</span> : usage?.remaining === null ? <span>Analyses are saved to your workspace.</span> : usage ?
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
        <p className="muted">This analysis requires {estimate} {estimate === 1 ? "token" : "tokens"}.</p>
        <p className="meta-line">Current balance · {usage?.wallet?.availableBalance ?? 0} tokens</p>
        <div className="flex flex-wrap gap-2">{usage?.recharge !== false && <Link className="button primary" href="/recharge">Recharge tokens</Link>}
          <button className="button" type="button" onClick={() => tokenDialog.current?.close()}>Cancel</button></div>
      </div>
    </dialog>
  </div>;
}
