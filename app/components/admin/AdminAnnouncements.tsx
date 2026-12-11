"use client";

import { useState } from "react";
import { AdminField } from "./AdminSettings";
import { adminFetch } from "./client";
import { Confirmation, Loading, PageButtons, Result, useAdminData } from "./shared";

const blank = { title: "", message: "", kind: "announcement", audience: "all", placement: "all", userIds: [],
  lowBalance: 5, startsAt: "", endsAt: "", actionLabel: "", actionUrl: "", active: true };
type Announcement = typeof blank & { id?: string };

function AnnouncementEditor({ row, saved }: { row: Announcement; saved: () => void }) {
  const [draft, setDraft] = useState({ ...blank, ...row });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setPending(true); setError("");
    try {
      const value = Object.fromEntries(Object.keys(blank).map((key) => [key, draft[key as keyof typeof blank] ?? ""]));
      await adminFetch(row.id ? "announcements/" + row.id : "announcements", row.id ? "PATCH" : "POST", {
        value, reason: fields.get("reason"), confirmed: fields.has("confirm"),
      });
      saved();
    } catch (error) { setError((error as Error).message); }
    finally { setPending(false); }
  }
  return <form className="stack mt-3" method="post" onSubmit={(event) => void submit(event)}>
    <div className="admin-form-grid">{Object.keys(blank).map((key) => <AdminField key={key} name={key}
      value={draft[key as keyof typeof blank] ?? ""} set={(value) => setDraft({ ...draft, [key]: value })} />)}</div>
    <Confirmation /><button className="button primary w-fit" type="submit" disabled={pending}>{pending ? "Saving…" : "Save announcement"}</button>
    <Result error={error} />
  </form>;
}

export default function AdminAnnouncements() {
  const [page, setPage] = useState(1);
  const [saved, setSaved] = useState(false);
  const { data, error, reload } = useAdminData<{ rows: Announcement[]; total: number; limit: number }>("announcements?page=" + page);
  function refresh() { setSaved(true); reload(); }
  return <div className="stack"><Result error={error} message={saved ? "Announcement saved." : undefined} />
    {!data && !error && <Loading />}
    {data && <>
      <details className="panel admin-details"><summary>Create announcement</summary><AnnouncementEditor row={blank} saved={refresh} /></details>
      {data.rows.map((row) => <details className="panel admin-details" key={row.id}><summary>{row.title} · {row.active ? "Enabled" : "Disabled"}</summary>
        <AnnouncementEditor row={row} saved={refresh} /></details>)}
      <PageButtons page={page} total={data.total} limit={data.limit} change={setPage} />
    </>}
  </div>;
}

