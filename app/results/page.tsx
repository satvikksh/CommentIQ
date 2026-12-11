import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight, Play } from "lucide-react";
import Workbench from "@/components/layout/Workbench";
import ResultsExplorer from "@/components/analysis/ResultsExplorer";
import { SentimentBars } from "@/components/dashboard/ReportCharts";
import { reportOwner } from "@/lib/auth/report-owner";
import { getOwnedReport, reportAccess, reportMetrics, visibleReport } from "@/services/report.service";
import { getPlatform } from "@/services/platform";
import type { CategoryDefinition } from "@/lib/platform-contract";
import { prisma } from "@/lib/prisma";

export const metadata: Metadata = { title: "Analysis results" };

type Snapshot = {
  id: string; title: string; thumbnail: string | null; channelTitle: string | null; channelId: string | null;
  description: string | null; duration: string | null; publishedAt: string | null; views: number | null;
  likes: number | null; comments: number | null;
};

const sections = [
  ["trendingTopics", "Discussion topics"], ["praise", "Positive highlights"], ["complaints", "Common complaints"],
  ["questions", "Frequently asked questions"], ["suggestions", "Suggestions"], ["featureRequests", "Feature requests"],
  ["bugReports", "Reported bugs"], ["userIntent", "Audience expectations"], ["actionableInsights", "Creator next steps"],
  ["spam", "Spam signals"], ["keywords", "Keywords"],
] as const;

export default async function ResultsPage({ searchParams }: { searchParams: Promise<{ analysisId?: string }> }) {
  const { analysisId } = await searchParams;
  const [owner, platform] = await Promise.all([reportOwner(), getPlatform()]);
  const persisted = typeof analysisId === "string" ? await getOwnedReport(analysisId, owner, platform) : null;
  const access = reportAccess(platform, !persisted?.userId);
  const report = persisted && visibleReport(persisted, access);
  if (!report) return <Workbench><div className="narrow panel stack"><h1>{analysisId ? "Analysis unavailable" : "Analysis results"}</h1>
    <p className="muted">{analysisId ? "This report may require the account or guest session that created it." : "Analyze a video or open a report from your history."}</p>
    <div className="flex flex-wrap gap-2"><Link className="button primary" href="/analyze">Analyze a video</Link>
      {owner.userId ? access.history && <Link className="button" href="/history">History</Link> : <Link className="button" href={"/login?callbackUrl=" + encodeURIComponent("/results?analysisId=" + (analysisId ?? ""))}>Log in</Link>}
    </div></div></Workbench>;

  const [metrics, settings] = await Promise.all([
    reportMetrics(report.id),
    owner.userId ? prisma.settings.findUnique({ where: { userId: owner.userId }, select: { exportPreferences: true } }) : null,
  ]);
  const storedFormat = (settings?.exportPreferences as { format?: string } | null)?.format;
  const formats = access.export ? (["csv", "pdf", "json", "xlsx"] as const).filter((format) => platform.features[format === "xlsx" ? "excel" : format]) : [];
  const preferredFormat = formats.find((format) => format === storedFormat) ?? formats[0];
  const originalDefinitions = (report.requestOptions as { categories?: CategoryDefinition[] } | null)?.categories ?? [];
  const categories = [...new Map([...originalDefinitions, ...platform.categories].map((category) => [category.id, category])).values()]
    .filter((category) => (category.active && !category.archived) || metrics.categoryCounts.some((row) => row.name === category.id)).sort((a, b) => a.order - b.order);
  const metadata = (report.aiMetadata ?? {}) as Record<string, unknown>;
  const video = { ...report.video, ...report.videoSnapshot as Snapshot | null };
  const unclassified = metrics.fetched - metrics.classified;
  const coverage = metrics.fetched ? Math.round(metrics.classified * 1000 / metrics.fetched) / 10 : 0;
  const sentimentTotal = Object.values(metrics.sentimentCounts).reduce((a, b) => a + b, 0);
  const totals = [
    ["Views", video.views], ["Likes", video.likes], ["YouTube comments", video.comments],
    ["Fetched", metrics.fetched],
    ...(access.categories || access.sentiment ? [["Classified", metrics.classified], ["Coverage", coverage + "%"]] as const : []),
  ] as const;
  const external = "https://www.youtube.com/watch?v=" + encodeURIComponent(report.video.youtubeId);

  return <Workbench><div className="stack">
    <div className="flex justify-between flex-wrap items-center gap-2">
      <p className="kicker">Analysis results</p><Link className="button" href="/analyze">Analyze another video</Link>
    </div>
    <section className="panel stack">
      <div className="grid gap-5 md:grid-cols-[minmax(0,16rem)_1fr] items-center">
        {video.thumbnail ? <Image className="image-box" src={video.thumbnail} alt="" width={560} height={315} priority /> :
          <div className="image-box grid place-items-center"><Play size={36} className="accent-text" /></div>}
        <div className="stack gap-2">
          <h1>{video.title}</h1>
          <p className="meta-line">{video.channelTitle ?? "Channel unavailable"} {video.publishedAt && <span>· {new Date(video.publishedAt).toISOString().slice(0, 10)}</span>}
            {video.duration && <span>· {video.duration.replace(/^PT/, "").toLowerCase()}</span>}</p>
          <a href={external} className="text-link text-sm inline-flex gap-1 items-center w-fit" target="_blank" rel="noreferrer">Open on YouTube <ArrowUpRight size={15} /></a>
          {video.description && <details className="text-sm"><summary>Video description</summary><p className="comment-text muted mt-2">{video.description}</p></details>}
        </div>
      </div>
      <div className="stats-grid">{totals.map(([label, value]) => <div key={label} className="stat-box"><div className="stat-value">{value?.toLocaleString() ?? "—"}</div><p className="meta-line">{label}</p></div>)}</div>
      {typeof metadata.collectionIssue === "string" && <p className="notice danger">Comment collection ended early. {metadata.collectionIssue}</p>}
      {(access.categories || access.sentiment) && unclassified > 0 && <p className="notice">{unclassified.toLocaleString()} {unclassified === 1 ? "comment is" : "comments are"} missing a category or sentiment. All fetched comments are available below. {typeof metadata.classificationIssue === "string" ? metadata.classificationIssue : ""}</p>}
    </section>
    {(access.summary || access.sentiment) && <div className="report-grid">
      {access.summary && <section className="panel stack">
        <div className="flex items-center justify-between flex-wrap gap-2"><h2>AI summary</h2>{report.overallSentiment && <span className={"pill " + report.overallSentiment.toLowerCase()}>{report.overallSentiment} audience sentiment</span>}</div>
        <p className="comment-text">{report.summary ?? "An AI summary is currently unavailable for this report."}</p>
        {typeof metadata.summarySampleSize === "number" && <p className="meta-line">Generated from classification totals and {metadata.summarySampleSize} sampled comments.</p>}
        {sections.map(([key, title]) => {
          const values = metadata[key];
          const items = Array.isArray(values) ? values.filter((value): value is string => typeof value === "string" && Boolean(value.trim())) : [];
          if (!items.length) return null;
          return <details key={key} className="border-t pt-2 text-sm"><summary className="font-semibold">{title}</summary><ul className="list-disc pl-5 mt-2 stack gap-1 muted">
            {items.map((item, index) => <li key={index}>{item}</li>)}
          </ul></details>;
        })}
      </section>}
      {access.sentiment && <section className="panel stack">
        <h2>Sentiment</h2><SentimentBars counts={metrics.sentimentCounts} />
        <dl className="stack gap-2">{Object.entries(metrics.sentimentCounts).map(([label, value]) => <div key={label} className="list-row">
          <dt className={"pill " + label.toLowerCase()}>{label}</dt><dd className="meta-line">{value.toLocaleString()} · {sentimentTotal ? Math.round(value * 1000 / sentimentTotal) / 10 : 0}%</dd>
        </div>)}
          {metrics.fetched > sentimentTotal && <div className="list-row"><dt className="pill">Unclassified sentiment</dt><dd className="meta-line">{metrics.fetched - sentimentTotal}</dd></div>}
        </dl>
      </section>}
    </div>}
    <ResultsExplorer id={report.id} videoId={report.video.youtubeId} signedIn={Boolean(owner.userId)}
      categoryCounts={access.categories ? metrics.categoryCounts : []} definitions={access.categories ? categories : []} access={access} formats={formats} classified={metrics.classified} uncategorized={metrics.uncategorized}
      summary={report.summary} saved={report.isBookmarked} preferredFormat={preferredFormat} />
  </div></Workbench>;
}
