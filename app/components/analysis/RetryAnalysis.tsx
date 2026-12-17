"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { RotateCcw } from "lucide-react";

export default function RetryAnalysis({ analysisId, mode, label }: {
  analysisId: string; mode: "classification" | "summary"; label: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();

  async function retry() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/analyze/recovery", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ analysisId, mode }),
      });
      const result = await response.json();
      if (!response.ok || !result.job) throw new Error(result.error || "Could not start this retry.");
      router.push("/processing?jobId=" + encodeURIComponent(result.job.id));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not start this retry.");
      setBusy(false);
    }
  }
  return <div className="stack gap-2">
    <button type="button" className="button w-fit" onClick={() => void retry()} disabled={busy}>
      <RotateCcw size={15} aria-hidden /> {busy ? "Starting…" : label}
    </button>
    {error && <p role="alert" className="notice danger">{error}</p>}
  </div>;
}
