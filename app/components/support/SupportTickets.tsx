"use client";

import { useEffect, useState } from "react";

type Ticket = { id: string; subject: string; description: string; status: string; priority: string; createdAt: string;
  messages: { role: string; text: string; at: string }[] };
type Page = { rows: Ticket[]; total: number; page: number; limit: number };

export default function SupportTickets() {
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Page>();
  const [version, setVersion] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const control = new AbortController();
    fetch("/api/support?page=" + page, { signal: control.signal }).then(async (response) => {
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error);
      setResult(payload.data);
    }).catch((error: Error) => { if (!control.signal.aborted) setError(error.message); });
    return () => control.abort();
  }, [page, version]);
  async function submit(event: React.FormEvent<HTMLFormElement>, id?: string) {
    event.preventDefault();
    const form = event.currentTarget;
    setWaiting(true); setMessage(""); setError("");
    try {
      const data = Object.fromEntries(new FormData(form));
      const response = await fetch("/api/support", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...data, ...(id ? { action: "reply", id } : { action: "create" }) }) });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error);
      form.reset(); setPage(1); setVersion((value) => value + 1);
      setMessage(id ? "Reply sent." : "Ticket created.");
    } catch (error) { setError((error as Error).message); }
    finally { setWaiting(false); }
  }
  return <div className="stack">
    <form method="post" className="panel stack" onSubmit={(event) => void submit(event)}>
      <h2>Open a ticket</h2><label className="field">Subject<input name="subject" required minLength={4} maxLength={120} /></label>
      <label className="field">What happened?<textarea name="description" required minLength={10} maxLength={3000} /></label>
      <div className="grid gap-3 sm:grid-cols-2"><label className="field">Related analysis ID (optional)<input name="analysisId" maxLength={24} /></label>
        <label className="field">Related order ID (optional)<input name="orderId" maxLength={39} /></label></div>
      <button className="button primary w-fit" type="submit" disabled={waiting || !result}>{waiting ? "Sending…" : "Send ticket"}</button>
    </form>
    {error && <p className="notice danger" role="alert">{error}</p>}{message && <p className="notice" role="status">{message}</p>}
    <section className="panel stack"><h2>Your tickets</h2>
      {!result && !error && <p className="muted">Loading tickets…</p>}{result?.rows.length === 0 && <p className="muted">You have no support tickets.</p>}
      {result?.rows.map((row) => <details key={row.id}><summary>{row.subject} · {row.status.replaceAll("_", " ").toLowerCase()}</summary>
        <div className="stack mt-2"><p className="meta-line">{row.id} · {new Date(row.createdAt).toLocaleDateString("en-IN")}</p>
          <p className="whitespace-pre-wrap">{row.description}</p>
          {row.messages.map((entry, index) => <div className="panel stack gap-1" key={index}><strong>{entry.role === "support" ? "CommentIQ support" : "You"}</strong>
            <p className="whitespace-pre-wrap">{entry.text}</p></div>)}
          {row.status !== "CLOSED" && <form method="post" className="stack" onSubmit={(event) => void submit(event, row.id)}>
            <label className="field">Reply<textarea name="message" maxLength={3000} required /></label>
            <button className="button w-fit" type="submit" disabled={waiting}>Send reply</button>
          </form>}</div>
      </details>)}
      {result && result.total > result.limit && <div className="flex gap-2">
        <button className="button" type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
        <button className="button" type="button" disabled={page * result.limit >= result.total} onClick={() => setPage(page + 1)}>Next</button>
      </div>}
    </section>
  </div>;
}

