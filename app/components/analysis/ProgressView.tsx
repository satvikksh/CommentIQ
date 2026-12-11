"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, Check, Circle, LoaderCircle } from "lucide-react";
import { stages, type JobProgress } from "@/lib/analysis-contract";

import { walletChangedEvent } from "@/lib/billing-contract";

const ordered = Object.keys(stages).filter((key) => key !== "failed") as (keyof typeof stages)[];

export default function ProgressView({ jobId }: { jobId: string }) {
  const [job, setJob] = useState<JobProgress | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    const url = "/api/analyze?jobId=" + encodeURIComponent(jobId);

    async function tick(method: "GET" | "PATCH") {
      try {
        const response = await fetch(url, { method, signal: controller.signal, cache: "no-store" });
        const payload = await response.json();
        if (controller.signal.aborted) return;
        if (response.status === 404 || response.status === 401) {
          setError(payload.error ?? "This analysis is unavailable.");
          return;
        }
        if (!response.ok) throw new Error(payload.error);
        const next = payload.job as JobProgress;
        setJob(next);
        setError("");
        failures = 0;
        if (next.finishedAt) window.dispatchEvent(new Event(walletChangedEvent));
        else {
          timer = setTimeout(() => void tick(next.retryInMs > 3500 ? "GET" : "PATCH"),
            next.retryInMs > 3500 ? Math.min(next.retryInMs, 3500) : Math.max(140, next.retryInMs));
        }
      } catch {
        if (controller.signal.aborted) return;
        setError("Connection interrupted. Reconnecting to your saved analysis…");
        failures++;
        timer = setTimeout(() => void tick("GET"), Math.min(12_000, 700 * 2 ** failures));
      }
    }
    void tick("GET");
    return () => { controller.abort(); clearTimeout(timer); };
  }, [jobId, retry]);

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
      setRetry((current) => current + 1);
      window.dispatchEvent(new Event(walletChangedEvent));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not cancel this analysis.");
    } finally {
      setCancelling(false);
    }
  }

  const index = job ? ordered.indexOf(job.stage) : -1;
  const loadingPercent = job && job.totalBatches > 0 && job.fetched ? Math.round(job.processed * 100 / job.fetched) : null;
  return <section className="panel stack">
    {error && <div role="status" className="notice danger flex flex-wrap justify-between items-center gap-2">{error}<button className="button" onClick={() => setRetry(retry + 1)}>Retry connection</button></div>}
    {!job && !error && <div className="skeleton h-16" aria-label="Loading progress" aria-busy="true" />}
    {job && <>
      <div className="stack gap-2" aria-live="polite">
        <h2>{stages[job.stage]}</h2>
        <div className="meta-line">
          <span>{job.fetched.toLocaleString()} fetched</span>
          <span>{job.processed.toLocaleString()} processed</span>
          <span>{job.classified.toLocaleString()} classified</span>
          {job.totalBatches > 0 && <span>Batch {job.batch} of {job.totalBatches}</span>}
          <span>{Math.floor(elapsed / 60)}m {elapsed % 60}s elapsed</span>
        </div>
        {loadingPercent !== null && <label className="field">Comment processing · {loadingPercent}%<progress className="progress-track" value={job.processed} max={job.fetched} /></label>}
      </div>
      {job.error && <p className="notice danger">{job.error}</p>}
      {job.stage !== "failed" && <ol className="stack gap-2">{ordered.map((key, position) => <li key={key} className={"flex items-center gap-2 text-sm " + (position > index ? "muted" : "")}>
        {position < index || job.stage === "completed" ? <Check size={15} className="accent-text" /> :
          position === index ? <LoaderCircle size={15} className="accent-text motion-safe:animate-spin" /> : <Circle size={15} />}
        {stages[key]}
      </li>)}</ol>}
      {job.stage === "completed" && job.analysisId && <Link className="button primary w-fit" href={"/results?analysisId=" + job.analysisId}>View results <ArrowRight size={16} /></Link>}
      {!job.finishedAt && <button type="button" className="button subtle w-fit" onClick={() => void cancel()} disabled={cancelling}>{cancelling ? "Cancelling…" : "Cancel analysis"}</button>}
      {job.stage === "failed" && <Link className="button w-fit" href="/analyze">Start a new analysis</Link>}
    </>}
  </section>;
}
