"use client";

import { useState } from "react";
import Link from "next/link";
import { Bookmark, Clipboard, FileDown } from "lucide-react";

export default function ExportActions({ analysisId, summary, signedIn, initialSaved, filters, preferredFormat = "csv", formats, allowBookmark = true, allowSave = true }: {
  analysisId: string; summary: string | null; signedIn: boolean; initialSaved: boolean; filters: string; preferredFormat?: string; formats: string[]; allowBookmark?: boolean; allowSave?: boolean;
}) {
  const [saved, setSaved] = useState(initialSaved);
  const [reportUrl, setReportUrl] = useState("");
  const [format, setFormat] = useState(preferredFormat);
  const [scope, setScope] = useState("filtered");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const callback = encodeURIComponent("/results?analysisId=" + analysisId);

  async function save(mode: "bookmark" | "report") {
    setBusy(mode);
    setMessage("");
    try {
      const response = await fetch(mode === "bookmark" ? "/api/bookmark" : "/api/report/share", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(mode === "bookmark" ? { analysisId, bookmarked: !saved } : { analysisId }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error);
      if (mode === "bookmark") setSaved(payload.data.bookmarked);
      else setReportUrl(payload.data.shareUrl);
      setMessage(mode === "report" ? "Report saved." : payload.data.bookmarked ? "Analysis bookmarked." : "Analysis bookmark removed.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not save this report."); }
    finally { setBusy(""); }
  }

  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); setMessage("Copied to clipboard."); }
    catch { setMessage("Could not access the clipboard."); }
  }

  async function download() {
    setBusy("export");
    setMessage("");
    try {
      const params = new URLSearchParams(scope === "filtered" ? filters : "");
      params.set("analysisId", analysisId);
      const response = await fetch("/api/export/" + format + "?" + params.toString());
      if (!response.ok) throw new Error((await response.json()).error ?? "Export failed.");
      const href = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = "commentiq-" + analysisId + "." + format;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
      setMessage("Export ready.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Export failed."); }
    finally { setBusy(""); }
  }

  if (!formats.length && !allowBookmark && !allowSave && !summary) return null;
  return <section className="panel stack">
    <h2>Export & save</h2>
    {!!formats.length && <div className="flex flex-wrap items-end gap-2">
      <label className="field">Format<select value={format} onChange={(event) => setFormat(event.target.value)}>{formats.map((value) => <option value={value} key={value}>{value === "xlsx" ? "Excel" : value.toUpperCase()}</option>)}</select></label>
      <label className="field">Comments<select value={scope} onChange={(event) => setScope(event.target.value)}><option value="filtered">Current filters</option><option value="all">All comments</option></select></label>
      <button className="button primary" type="button" onClick={download} disabled={Boolean(busy)}><FileDown size={15} /> {busy === "export" ? "Preparing…" : "Download"}</button>
    </div>}
    <div className="flex flex-wrap gap-2">
      {signedIn ? <>
        {allowBookmark && <button className="button" type="button" onClick={() => save("bookmark")} disabled={Boolean(busy)} aria-pressed={saved}><Bookmark size={15} /> {saved ? "Remove analysis bookmark" : "Bookmark analysis"}</button>}
        {allowSave && <button className="button" type="button" onClick={() => save("report")} disabled={Boolean(busy)}>Save report</button>}
      </> : (allowBookmark || allowSave) && <Link className="button" href={"/login?callbackUrl=" + callback}>Log in to save this report</Link>}
      {summary && <button className="button" onClick={() => copy(summary)} type="button"><Clipboard size={15} /> Copy summary</button>}
      {reportUrl && <button className="button" onClick={() => copy(reportUrl)} type="button"><Clipboard size={15} /> Copy private report link</button>}
    </div>
    {message && <p className="meta-line" role="status">{message}</p>}
  </section>;
}
