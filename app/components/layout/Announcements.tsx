import type { activeAnnouncements } from "@/services/platform";

export default function Announcements({ rows }: { rows: Awaited<ReturnType<typeof activeAnnouncements>> }) {
  return rows.length ? <div className="stack gap-2" aria-label="Platform announcements">{rows.map((row) => <aside key={row.id} className="notice stack gap-2">
    <strong>{row.title}</strong><p className="whitespace-pre-wrap">{row.message}</p>
    {row.actionUrl && row.actionLabel && <a className="text-link w-fit" href={row.actionUrl}>{row.actionLabel}</a>}
  </aside>)}</div> : null;
}

