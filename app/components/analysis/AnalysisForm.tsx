"use client";

import Link from "next/link";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { ArrowRight, Link2, Search, Video, X } from "lucide-react";
import { defaultOptions, insightOptions, type JobProgress } from "@/lib/analysis-contract";

type VideoPreview = { id: string; title: string; thumbnail: string | null; channelTitle: string; comments: number | null };
type Usage = { remaining: number | null; reserved: number; recent: { id: string; title: string | null }[] };

export default function AnalysisForm({ compact = false, defaults = defaultOptions }: { compact?: boolean; defaults?: string[] }) {
  const router = useRouter();
  const urlId = useId();
  const [usage, setUsage] = useState<Usage | null>(null);
  const [url, setUrl] = useState("");
  const [limit, setLimit] = useState("100");
  const [replies, setReplies] = useState(false);
  const [modules, setModules] = useState(defaults);
  const [preview, setPreview] = useState<VideoPreview | null>(null);
  const [pending, setPending] = useState("");
  const [message, setMessage] = useState("");
  const [usageError, setUsageError] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const requestKey = useRef<{ body: string; key: string } | null>(null);
  const submitting = useRef(false);
  const ready = usage !== null || usageError;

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
    if (usage?.remaining === 0) { dialog.current?.showModal(); return; }
    submitting.current = true;
    setPending("start");
    setMessage("");
    const body = JSON.stringify({ url, maxResults: Number(limit), includeReplies: replies, options: modules });
    try {
      if (requestKey.current?.body !== body) requestKey.current = { body, key: crypto.randomUUID() };
      const options = { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey.current.key }, body };
      let response = await fetch("/api/analyze", options);
      if (response.status === 428) response = await fetch("/api/analyze", options);
      const data = await response.json();
      if (data.code === "ANONYMOUS_LIMIT_REACHED") {
        setUsage((current) => ({ remaining: 0, reserved: 0, recent: current?.recent ?? [] }));
        dialog.current?.showModal();
        return;
      }
      if (!response.ok || !data.job) throw new Error(data.error ?? "The analysis could not start.");
      const job = data.job as JobProgress;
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
          {compact && <button className="button primary" type="submit" disabled={Boolean(pending) || !ready}>{pending ? "Starting…" : "Analyze comments"} <ArrowRight size={16} /></button>}
        </div>
      </div>
      {!compact && <>
        <div className="flex flex-wrap items-end gap-4">
          <label className="field">Maximum comments<input type="number" min="1" max="1000" required value={limit} onChange={(event) => setLimit(event.target.value)} /></label>
          <label className="flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" checked={replies} onChange={(event) => setReplies(event.target.checked)} /> Include public replies</label>
        </div>
        <details>
          <summary className="font-semibold text-sm">Analysis options</summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">{Object.entries(insightOptions).map(([key, title]) =>
            <label className="flex gap-2 items-center text-sm" key={key}><input type="checkbox" checked={modules.includes(key)}
              disabled={key === "sentiment" || key === "categories"}
              onChange={(event) => setModules(event.target.checked ? [...modules, key] : modules.filter((item) => item !== key))} /> {title}{(key === "sentiment" || key === "categories") && <span className="muted text-xs">Always included</span>}</label>
          )}</div>
          <button type="button" className="button mt-3" onClick={savePreset}>Save preset</button>
        </details>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="button primary" disabled={Boolean(pending) || !ready}>{pending === "start" ? "Starting…" : "Analyze comments"} <ArrowRight size={16} /></button>
          <button type="button" className="button" onClick={previewVideo} disabled={Boolean(pending) || !url.trim()}><Search size={16} /> {pending === "preview" ? "Loading…" : "Preview video"}</button>
        </div>
        {preview && <div className="flex flex-wrap gap-3 items-center">
          {preview.thumbnail && <Image src={preview.thumbnail} alt="" width={144} height={81} className="rounded max-w-full" />}
          <div className="stack gap-1"><strong>{preview.title}</strong><p className="meta-line">{preview.channelTitle} · {preview.comments?.toLocaleString() ?? "Unknown"} YouTube comments</p></div>
        </div>}
      </>}
    </form>
    <div className="meta-line">
      {usage?.remaining === null ? <span>Analyses are saved to your workspace.</span> : usage ?
        <span>{usage.remaining} of 5 free analyses remaining{usage.reserved ? " · " + usage.reserved + " in progress" : ""}</span> :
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
        <h2 id="quota-message">You&apos;ve used your 5 free analyses</h2>
        <p className="muted">Create a free account or log in to continue analyzing YouTube comments and access your analysis history.</p>
        <div className="flex flex-wrap gap-2"><Link href="/register?callbackUrl=/analyze" className="button primary">Create free account</Link><Link href="/login?callbackUrl=/analyze" className="button">Log in</Link></div>
      </div>
    </dialog>
  </div>;
}
