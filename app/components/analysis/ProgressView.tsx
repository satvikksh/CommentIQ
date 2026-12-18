"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, Circle, LoaderCircle } from "lucide-react";
import { stages, type JobProgress } from "@/lib/analysis-contract";

import { walletChangedEvent } from "@/lib/billing-contract";

const ordered = Object.keys(stages).filter((key) => !["failed", "partial", "cancelled"].includes(key)) as (keyof typeof stages)[];

export default function ProgressView({ jobId }: { jobId: string }) {
  const [job, setJob] = useState<JobProgress | null>(null);
  const [error, setError] = useState("");
  const [restart, setRestart] = useState({ resume: false });
  const [elapsed, setElapsed] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const [resuming, setResuming] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    const url = "/api/analyze?jobId=" + encodeURIComponent(jobId);

    function schedule(method: "GET" | "PATCH", delay: number) {
      timer = setTimeout(() => void tick(method), delay);
    }

    async function tick(method: "GET" | "PATCH", resume = false) {
      try {
        const response = await fetch(resume ? url + "&resume=true" : url, {
          method, cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(method === "PATCH" ? 65_000 : 15_000)]),
        });
        const payload = await response.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (resume) setResuming(false);
        if (!response.ok) {
          if (payload?.resumeAvailable) {
            schedule("GET", 0);
            return;
          }
          setError(payload?.error ?? "Connection interrupted. Reconnecting to your saved analysis…");
          if (payload?.retryable === false || [400, 401, 403, 404].includes(response.status)) return;
          const headerDelay = Number(response.headers.get("Retry-After")) * 1000;
          failures++;
          schedule("GET", Math.max(headerDelay || 0, payload?.retryInMs ?? 0, Math.min(12_000, 700 * 2 ** failures)));
          return;
        }
        if (!payload?.job) throw new Error("Job progress is unavailable.");
        const next = payload.job as JobProgress;
        setJob(next);
        setError("");
        failures = 0;
        if (next.finishedAt) window.dispatchEvent(new Event(walletChangedEvent));
        else if (!next.resumeAvailable) {
          if (next.retryInMs > 3500) schedule("GET", Math.min(next.retryInMs, next.retryIssue ? 15_000 : 3500));
          else schedule("PATCH", Math.max(200, next.retryInMs));
        }
      } catch {
        if (controller.signal.aborted) return;
        if (resume) setResuming(false);
        setError("Connection interrupted. Reconnecting to your saved analysis…");
        failures++;
        schedule("GET", Math.min(12_000, 700 * 2 ** failures));
      }
    }
    void tick(restart.resume ? "PATCH" : "GET", restart.resume);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [jobId, restart]);

  useEffect(() => {
    if (!job) return;
    const start = Date.parse(job.createdAt);
    const update = () => setElapsed(Math.max(0, Math.floor(((job.finishedAt ? Date.parse(job.finishedAt) : Date.now()) - start) / 1000)));
    const timer = setTimeout(update, 0);
    const interval = job.finishedAt ? null : setInterval(update, 1000);
    return () => { clearTimeout(timer); if (interval) clearInterval(interval); };
  }, [job]);

  async function cancel() {
    setCancelling(true);
    try {
      const response = await fetch("/api/analyze?jobId=" + encodeURIComponent(jobId), { method: "DELETE" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error ?? "Could not cancel this analysis.");
      setJob(payload.job);
      setRestart({ resume: false });
      window.dispatchEvent(new Event(walletChangedEvent));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not cancel this analysis.");
    } finally {
      setCancelling(false);
    }
  }

  const steps = job?.recoveryMode === "summary" ? ordered.slice(ordered.indexOf("summary")) :
    job?.recoveryMode === "classification" ? ordered.slice(ordered.indexOf("preparing")) : ordered;
  const index = job?.stage === "partial" ? steps.length : job ? steps.indexOf(job.stage) : -1;
  const loadingPercent = job && job.totalBatches > 0 && job.fetched ? Math.round(job.classified * 100 / job.fetched) : null;
  return <section className="panel stack">
    {error && <div role="status" className="notice danger flex flex-wrap justify-between items-center gap-2">{error}<button className="button" onClick={() => setRestart({ resume: false })}>Retry connection</button></div>}
    {!job && !error && <div className="skeleton h-16" aria-label="Loading progress" aria-busy="true" />}
    {job && <>
      <div className="stack gap-2" aria-live="polite">
        <h2>{job.resumeAvailable ? "Analysis paused" : stages[job.stage]}</h2>
        <div className="meta-line">
          <span>{job.fetched.toLocaleString()} of {(job.requestedComments ?? job.fetched).toLocaleString()} fetched</span>
          <span>{job.processed.toLocaleString()} processed</span>
          <span>{job.classified.toLocaleString()} classified</span>
          {!!job.estimatedTokens && <span>{job.finishedAt ? (job.consumedTokens ?? 0) + " tokens used · " + (job.releasedTokens ?? 0) + " released" : job.reservedTokens + " tokens reserved · " + (job.estimatedConsumption ?? 0) + " estimated used"}</span>}
          {!!job.failedComments && <span>{job.failedComments.toLocaleString()} unsuccessful</span>}
          {job.providerRequests != null && <span>{job.providerRequests} AI requests</span>}
          {job.fetched > 0 && job.totalBatches > 0 && <span>{(job.fetched - job.classified).toLocaleString()} remaining</span>}
          {job.summaryCovered > 0 && <span>{job.summaryCovered.toLocaleString()} reviewed for summary</span>}
          {job.totalBatches > 0 && <span>Batch {job.batch} of {job.totalBatches}</span>}
          <span>{Math.floor(elapsed / 60)}m {elapsed % 60}s elapsed</span>
        </div>
        {loadingPercent !== null && <label className="field">Classification coverage · {loadingPercent}%<progress className="progress-track" value={job.classified} max={job.fetched} /></label>}
      </div>
      {job.error && job.stage !== "cancelled" && <p className="notice danger">{job.error}</p>}
      {job.resumeAvailable && <button type="button" className="button primary w-fit" disabled={resuming || cancelling}
        onClick={() => { setResuming(true); setRestart({ resume: true }); }}>{resuming ? "Resuming…" : "Resume analysis"}</button>}
      {!job.finishedAt && job.retryIssue && <p role="status" className="notice">{job.retryIssue.message} Your analysis will retry automatically.</p>}
      {job.stage !== "failed" && job.stage !== "cancelled" && <ol className="stack gap-2">{steps.map((key, position) => <li key={key} className={"flex items-center gap-2 text-sm " + (position > index ? "muted" : "")}>
        {position < index || job.stage === "completed" ? <Check size={15} className="accent-text" /> :
          position === index ? <LoaderCircle size={15} className="accent-text motion-safe:animate-spin" /> : <Circle size={15} />}
        {stages[key]}
      </li>)}</ol>}
      {(job.stage === "completed" || job.stage === "partial" || (job.stage === "failed" || job.stage === "cancelled") && (job.recoveryMode || job.classified > 0 && job.consumedTokens != null)) && job.analysisId && <Link className="button primary w-fit" href={"/results?analysisId=" + job.analysisId}>View results <ArrowRight size={16} /></Link>}
      {!job.finishedAt && <button type="button" className="button subtle w-fit" onClick={() => void cancel()} disabled={cancelling || resuming}>{cancelling ? "Cancelling…" : "Cancel analysis"}</button>}
      {(job.stage === "failed" || job.stage === "cancelled") && !job.recoveryMode && <Link className="button w-fit" href="/analyze">Start a new analysis</Link>}
    </>}
  </section>;
}
