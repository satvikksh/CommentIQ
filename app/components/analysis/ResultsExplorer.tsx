"use client";

import { useEffect, useState } from "react";
import { AlertCircle, ArrowDown, Bug, CircleHelp, Flag, FolderOpen, Frown, Lightbulb, ListPlus, Meh, MessageCircle, Search, ShieldAlert, Smile } from "lucide-react";
import { categories } from "@/lib/analysis-contract";
import CommentCard, { type CommentRecord } from "./CommentCard";
import { labelCategory } from "@/lib/category-label";
import ExportActions from "./ExportActions";

interface Filters { search: string; category: string; sentiment: string; sort: string }
const initial: Filters = { search: "", category: "", sentiment: "", sort: "likes" };
const pageSize = 20;
const categoryIcons: Record<string, typeof FolderOpen> = {
  positive: Smile, negative: Frown, neutral: Meh, questions: CircleHelp, suggestions: Lightbulb,
  feedback: MessageCircle, requests: ListPlus, spam: Flag, toxic: ShieldAlert, funny: Smile,
  bug_reports: Bug, feature_requests: ListPlus, unclassified: AlertCircle,
};

export default function ResultsExplorer({ id, videoId, signedIn, categoryCounts, classified, uncategorized, summary, saved, preferredFormat }: {
  id: string; videoId: string; signedIn: boolean; categoryCounts: { name: string; count: number }[];
  classified: number; uncategorized: number; summary: string | null; saved: boolean; preferredFormat?: string;
}) {
  const [filters, setFilters] = useState(initial);
  const [page, setPage] = useState(1);
  const [state, setState] = useState<{ query: string; comments: CommentRecord[]; total: number; error?: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const names = [...new Set([...categories, ...categoryCounts.map(({ name }) => name), "unclassified"])];
  const counts = new Map(categoryCounts.map(({ name, count }) => [name, count]));
  counts.set("unclassified", uncategorized);
  const exportQuery = new URLSearchParams({ ...filters, search: filters.search.trim() }).toString();
  const query = exportQuery + "&page=" + page + "&limit=" + pageSize;
  const current = state?.query === query ? state : null;

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/history/" + id + "?" + query, { signal: controller.signal });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error ?? "Unable to load comments.");
        if (!controller.signal.aborted) setState({ comments: payload.data.comments, total: payload.meta.total, query });
      } catch (error) {
        if (!controller.signal.aborted) setState({ query, comments: [], total: 0, error: error instanceof Error ? error.message : "Unable to load comments." });
      }
    }, 160);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [id, query, retry]);

  function update(field: keyof Filters, value: string) {
    setFilters((previous) => ({ ...previous, [field]: value }));
    setPage(1);
  }

  function openCategory(name: string) {
    // Clear the other filters so this action shows the entire selected category.
    setFilters({ ...initial, category: name });
    setPage(1);
    document.getElementById("comment-explorer")?.focus({ preventScroll: true });
    document.getElementById("comment-explorer")?.scrollIntoView({ block: "start" });
  }

  return <>
    <section className="panel stack" aria-labelledby="categories-heading">
      <h2 id="categories-heading">Comment categories</h2>
      <div className="catalog-grid">{names.map((name) => {
        const count = counts.get(name) ?? 0;
        const ratio = name !== "unclassified" && classified ? Math.round(count * 100 / classified) + "%" : "";
        const Icon = categoryIcons[name] ?? FolderOpen;
        return <button className="catalog-button" type="button" key={name} onClick={() => openCategory(name)} aria-pressed={filters.category === name}>
          <span className="flex justify-between gap-1"><span className={"pill " + name}><Icon size={13} /> {labelCategory(name)}</span><ArrowDown size={14} aria-hidden="true" /></span>
          <span className="meta-line"><strong className="text-sm">{count.toLocaleString()}</strong> {ratio}</span>
          <span className="sr-only">View comments</span>
        </button>;
      })}</div>
    </section>
    <section className="panel stack scroll-mt-3" id="comment-explorer" tabIndex={-1} aria-labelledby="explorer-heading">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 id="explorer-heading">Comment explorer</h2>
        <button type="button" className="button subtle" onClick={() => { setFilters(initial); setPage(1); }}>Reset filters</button></div>
      <div className="filter-grid">
        <label className="field search-filter"><span className="flex gap-1 items-center"><Search size={14} /> Search comments</span><input type="search" value={filters.search} onChange={(event) => update("search", event.target.value)} maxLength={200} placeholder="Text or author" /></label>
        <label className="field">Category<select value={filters.category} onChange={(event) => update("category", event.target.value)}>
          <option value="">All comments</option>{names.map((name) => <option key={name} value={name}>{labelCategory(name)} ({counts.get(name) ?? 0})</option>)}
        </select></label>
        <label className="field">Sentiment<select value={filters.sentiment} onChange={(event) => update("sentiment", event.target.value)}>
          <option value="">All sentiments</option><option>Positive</option><option>Negative</option><option>Neutral</option><option value="unclassified">Unclassified</option>
        </select></label>
        <label className="field">Sort by<select value={filters.sort} onChange={(event) => update("sort", event.target.value)}>
          <option value="likes">Most liked</option><option value="newest">Newest</option><option value="oldest">Oldest</option>
        </select></label>
      </div>
      {!current ? <div aria-busy="true" aria-label="Loading comments" className="stack"><div className="skeleton h-20" /><div className="skeleton h-20" /></div> :
        current.error ? <p className="notice danger" role="alert">{current.error} <button type="button" className="text-link" onClick={() => { setState(null); setRetry(retry + 1); }}>Retry</button></p> :
        <>
          <p className="meta-line" role="status">{current.total.toLocaleString()} matching {current.total === 1 ? "comment" : "comments"}</p>
          {current.comments.length ? <div>{current.comments.map((comment) => <CommentCard key={comment.id} comment={comment} analysisId={id} videoId={videoId} signedIn={signedIn} />)}</div> :
            <p className="notice">No comments match these filters.</p>}
          {current.total > pageSize && <nav className="flex items-center flex-wrap gap-2" aria-label="Comment pagination">
            <button className="button" type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <span className="meta-line">Page {page} of {Math.ceil(current.total / pageSize)}</span>
            <button className="button" type="button" disabled={page * pageSize >= current.total} onClick={() => setPage(page + 1)}>Next</button>
          </nav>}
        </>}
    </section>
    <ExportActions analysisId={id} summary={summary} signedIn={signedIn} initialSaved={saved} filters={exportQuery} preferredFormat={preferredFormat} />
  </>;
}
