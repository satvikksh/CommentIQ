import { getPlatform } from "@/services/platform";
import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth/server";
import { prisma } from "@/lib/prisma";
import { publishedReport } from "@/services/report.service";
import Workbench from "@/components/layout/Workbench";

export const metadata: Metadata = { title: "AI insights" };

export default async function AiInsights() {
  const { id } = await requireUser();
  if (!(await getPlatform()).features.summary) return <Workbench><section className="panel stack"><h1>Feature unavailable</h1><p>This feature is currently disabled.</p></section></Workbench>;
  const analyses = await prisma.analysis.findMany({
    where: { userId: id, ...publishedReport }, select: { id: true, title: true, summary: true, aiMetadata: true, createdAt: true },
    orderBy: { createdAt: "desc" }, take: 20,
  });
  return <Workbench><div className="stack">
    <h1>AI insights</h1><p className="leading-copy">Summaries, audience topics, and suggested next steps from your recent analyses.</p>
    {analyses.length ? analyses.map((analysis) => {
      const metadata = analysis.aiMetadata as { actionableInsights?: string[]; recommendations?: string[]; trendingTopics?: string[] } | null;
      return <article className="panel stack" key={analysis.id}>
        <div className="flex justify-between items-start flex-wrap gap-2"><h2>{analysis.title ?? "YouTube analysis"}</h2>
          <Link className="text-link text-sm" href={"/results?analysisId=" + analysis.id}>Full analysis</Link></div>
        <p className="muted text-sm">{analysis.summary ?? "AI summary unavailable."}</p>
        {metadata?.trendingTopics?.length ? <div className="flex flex-wrap gap-2">{metadata.trendingTopics.map((topic, index) => <span className="pill" key={index}>{topic}</span>)}</div> : null}
        {(metadata?.actionableInsights ?? metadata?.recommendations)?.length ? <ul className="list-disc pl-5 stack gap-1 text-sm">
          {(metadata?.actionableInsights ?? metadata?.recommendations)?.map((item, index) => <li key={index}>{item}</li>)}</ul> : null}
      </article>;
    }) : <div className="panel stack"><p className="muted">Insights will appear when you analyze a video.</p><Link className="button primary w-fit" href="/analyze">Analyze a video</Link></div>}
  </div></Workbench>;
}
