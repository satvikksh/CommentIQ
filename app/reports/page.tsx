import { getPlatform } from "@/services/platform";
import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth/server";
import { prisma } from "@/lib/prisma";
import { publishedReport } from "@/services/report.service";
import Workbench from "@/components/layout/Workbench";

export const metadata: Metadata = { title: "Saved reports" };
const limit = 20;

export default async function Reports({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const { id } = await requireUser();
  const { features } = await getPlatform();
  if (!features.reports) return <Workbench><section className="panel stack"><h1>Feature unavailable</h1><p>This feature is currently disabled.</p></section></Workbench>;
  const { page: input } = await searchParams;
  const page = input && /^\d{1,4}$/.test(input) ? Math.max(1, Number(input)) : 1;
  const where = { userId: id, analysis: { userId: id, ...publishedReport } };
  const [reports, total] = await Promise.all([
    prisma.savedReport.findMany({
      where, take: limit, skip: (page - 1) * limit, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: { analysis: { select: { title: true, totalComments: true } } },
    }),
    prisma.savedReport.count({ where }),
  ]);
  return <Workbench><div className="stack">
    <div className="flex flex-wrap items-center justify-between gap-2"><h1>Saved reports</h1>{features.history && features.bookmarks && <Link className="button" href="/history?bookmarked=true">Bookmarked analyses</Link>}</div>
    <section className="panel stack">
      {reports.length ? reports.map((report) => <article className="list-row" key={report.id}>
        <div className="stack gap-1"><Link className="text-link" href={"/report/" + report.id}>{report.name ?? report.analysis.title ?? "Analysis report"}</Link>
          <p className="meta-line">{report.analysis.totalComments.toLocaleString()} fetched · {report.createdAt.toISOString().slice(0, 10)}</p></div>
        <Link className="button" href={"/results?analysisId=" + report.analysisId + "#comment-explorer"}>Explore comments & export</Link>
      </article>) : <p className="notice">Save a report from an analysis to reopen it here.</p>}
      {(page > 1 || page * limit < total) && <nav className="flex flex-wrap gap-2" aria-label="Report pagination">
        {page > 1 && <Link className="button" href={"/reports?page=" + (page - 1)}>Previous</Link>}
        {page * limit < total && <Link className="button" href={"/reports?page=" + (page + 1)}>Next</Link>}
      </nav>}
    </section>
  </div></Workbench>;
}
