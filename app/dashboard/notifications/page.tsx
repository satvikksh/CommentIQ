import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth/server";
import { prisma } from "@/lib/prisma";
import Workbench from "@/components/layout/Workbench";
import MarkRead from "@/components/dashboard/MarkRead";

export const metadata: Metadata = { title: "Activity" };
export default async function Activity() {
  const user = await requireUser();
  const notifications = await prisma.notification.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, take: 50 });
  return <Workbench><div className="narrow stack">
    <div className="flex flex-wrap justify-between gap-2 items-center"><h1>Activity</h1>{notifications.some((item) => !item.isRead) && <MarkRead />}</div>
    {notifications.length ? <section className="panel">{notifications.map((item) => <article key={item.id} className="list-row">
      <div className="stack gap-1"><h3>{item.title} {!item.isRead && <span className="pill">Unread</span>}</h3><p className="muted text-sm">{item.message}</p><p className="meta-line">{item.createdAt.toISOString().slice(0, 10)}</p></div>
      {item.analysisId && <Link className="text-link text-sm" href={"/results?analysisId=" + item.analysisId}>Open analysis</Link>}
    </article>)}</section> : <p className="notice">You’re all caught up. Analysis notifications appear here.</p>}
  </div></Workbench>;
}
