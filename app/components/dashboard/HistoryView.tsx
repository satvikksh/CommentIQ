"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Trash2 } from "lucide-react";

interface Row { id: string; title: string | null; video: { title: string }; createdAt: string; totalComments: number; classifiedCount: number | null; status: string; isBookmarked: boolean }
interface Page { rows: Row[]; total: number; query: string; error?: string }
const limit = 15;

export default function HistoryView({ savedOnly, searchable, filterable, bookmarks }: { savedOnly: boolean; searchable: boolean; filterable: boolean; bookmarks: boolean }) {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("desc");
  const [status, setStatus] = useState("");
  const [bookmarked, setBookmarked] = useState(savedOnly);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Page | null>(null);
  const [target, setTarget] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [refresh, setRefresh] = useState(0);
  const confirm = useRef<HTMLDialogElement>(null);
  const params = new URLSearchParams({ search, sort, page: String(page), limit: String(limit), ...(bookmarked && { bookmarked: "true" }) });
  if (status) params.set("status", status);
  const query = params.toString();
  const visible = data?.query === query ? data : null;

  useEffect(() => {
    const control = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/history?" + query, { signal: control.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        if (!control.signal.aborted) setData({ rows: result.data, total: result.meta.total, query });
      } catch (error) {
        if (!control.signal.aborted) setData({ rows: [], total: 0, query, error: error instanceof Error ? error.message : "Could not load history." });
      }
    }, 160);
    return () => { clearTimeout(timer); control.abort(); };
  }, [query, refresh]);

  async function remove() {
    if (!target) return;
    setBusy(true);
    setFeedback("");
    try {
      const response = await fetch("/api/history/" + target.id, { method: "DELETE" });
      if (!response.ok) throw new Error();
      confirm.current?.close();
      setFeedback("Analysis deleted.");
      if (visible?.rows.length === 1 && page > 1) setPage(page - 1);
      setRefresh(refresh + 1);
    } catch { setFeedback("Could not delete this analysis."); }
    finally { setBusy(false); }
  }

  return <section className="panel stack">
    <div className="filter-grid">
      {searchable && <label className="field search-filter">Search history<input type="search" value={search} maxLength={200} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="Video title" /></label>}
      {filterable && <><label className="field">Status<select value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}><option value="">All reports</option><option value="completed">Completed</option><option value="incomplete">Incomplete</option></select></label>
      <label className="field">Sort<select value={sort} onChange={(event) => { setSort(event.target.value); setPage(1); }}><option value="desc">Newest</option><option value="asc">Oldest</option></select></label></>}
      {bookmarks && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={bookmarked} onChange={(event) => { setBookmarked(event.target.checked); setPage(1); }} /> Bookmarked</label>}
    </div>
    {!visible ? <div className="skeleton h-28" aria-busy="true" aria-label="Loading history" /> :
      visible.error ? <p className="notice danger" role="alert">{visible.error} <button className="text-link" onClick={() => setRefresh(refresh + 1)}>Retry</button></p> :
      <><p className="meta-line" role="status">{visible.total.toLocaleString()} matching analyses</p>
        {visible.rows.length ? <div>{visible.rows.map((report) => <article className="list-row" key={report.id}>
          <div className="stack gap-1"><Link className="text-link" href={"/results?analysisId=" + report.id}>{report.title ?? report.video.title}</Link>
            <span className="meta-line">{report.createdAt.slice(0, 10)} · {report.totalComments.toLocaleString()} fetched
              {report.classifiedCount !== null && " · " + report.classifiedCount.toLocaleString() + " classified"}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2"><span className="pill">{report.status === "incomplete" ? "Incomplete" : "Completed"}</span>
            <button type="button" className="button icon danger" aria-label={"Delete " + (report.title ?? report.video.title)} onClick={() => { setTarget(report); setFeedback(""); confirm.current?.showModal(); }}><Trash2 size={15} /></button>
          </div>
        </article>)}</div> : <p className="notice">No analyses match your filters.</p>}
        {visible.total > limit && <nav className="flex flex-wrap gap-2 items-center" aria-label="History pagination">
          <button type="button" className="button" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span className="meta-line">Page {page} of {Math.ceil(visible.total / limit)}</span>
          <button type="button" className="button" disabled={page * limit >= visible.total} onClick={() => setPage(page + 1)}>Next</button>
        </nav>}
      </>}
    {feedback && <p className="meta-line" role="status">{feedback}</p>}
    <dialog className="panel modal" ref={confirm} aria-labelledby="delete-title">
      <div className="stack"><h2 id="delete-title">Delete this analysis?</h2><p className="muted">This removes the report for <strong>{target?.title ?? target?.video.title}</strong> and its saved comments.</p>
        <div className="flex flex-wrap gap-2"><button className="button" type="button" onClick={() => confirm.current?.close()} disabled={busy}>Cancel</button>
          <button className="button danger" type="button" onClick={remove} disabled={busy}>{busy ? "Deleting…" : "Delete analysis"}</button></div>
        {feedback && <p className="meta-line" role="status">{feedback}</p>}
      </div>
    </dialog>
  </section>;
}
