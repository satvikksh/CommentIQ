import { getPlatform } from "@/services/platform";
import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight, Bookmark, FileText, History, Plus } from "lucide-react";
import { requireUser } from "@/lib/auth/server";
import Workbench from "@/components/layout/Workbench";
import { SentimentBars, SentimentTrend } from "@/components/dashboard/ReportCharts";
import { dashboardData } from "@/services/dashboard.service";
import { WalletOverview } from "@/components/billing/Wallet";
import { getWallet, publicWallet } from "@/services/token-wallet";
import { labelCategory } from "@/lib/category-label";

export const metadata: Metadata = { title: "Dashboard" };

export default async function Dashboard() {
  const user = await requireUser();
  const [data, wallet, platform] = await Promise.all([dashboardData(user.id), getWallet(user.id), getPlatform()]);
  const settings = platform.features;
  const categoryNames = new Map(platform.categories.map((item) => [item.id, item.name]));
  const stats = [
    ["Analyses", data.stats.totalAnalyses], ["Videos analyzed", data.stats.videosAnalyzed], ["Comments fetched", data.stats.fetched],
    ...(settings.sentiment || settings.categorization ? [["Comments classified", data.stats.classified]] as const : []),
    ...(settings.reports ? [["Saved reports", data.stats.savedReports]] as const : []),
    ...(settings.bookmarks ? [["Bookmarked comments", data.stats.bookmarks]] as const : []),
  ] as const;
  return <Workbench><div className="stack">
    <header className="flex flex-wrap justify-between items-end gap-3">
      <div className="stack gap-2"><h1>Audience overview</h1><p className="muted">Your video analyses, audience sentiment, and saved comments.</p></div>
      {settings.analysis && <Link className="button primary" href="/analyze"><Plus size={17} /> Analyze video</Link>}
    </header>
    <WalletOverview initial={publicWallet(wallet)} commentsPerToken={platform.tokens.commentsPerToken} basicMultiplier={platform.tokens.basicMultiplier} minimumAnalysisTokens={platform.tokens.minimumAnalysisTokens} />
    <div className="stats-grid">{stats.map(([label, count]) => <div className="panel stack gap-2" key={label}><p className="meta-line">{label}</p><p className="stat-value">{count.toLocaleString()}</p></div>)}</div>
    <div className="flex flex-wrap gap-2">
      {settings.history && <Link className="button" href="/history"><History size={16} /> History</Link>}
      {settings.reports && <Link className="button" href="/reports"><FileText size={16} /> Saved reports</Link>}
      {settings.bookmarks && <Link className="button" href="/bookmarks"><Bookmark size={16} /> Bookmarks</Link>}
    </div>
    {settings.sentiment && <div className="report-grid">
      <section className="panel stack"><h2>Sentiment over time</h2><SentimentTrend rows={data.trends} /></section>
      <section className="panel stack"><h2>Sentiment distribution</h2><SentimentBars counts={data.sentimentCounts} />
        <div className="flex flex-wrap gap-2">{Object.entries(data.sentimentCounts).map(([key, value]) => <span className={"pill " + key.toLowerCase()} key={key}>{key} · {value.toLocaleString()}</span>)}</div>
      </section>
    </div>}
    {(settings.history || settings.categorization) && <div className="report-grid">
      {settings.history && <section className="panel stack">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2>Recent analyses</h2><Link className="text-link text-sm" href="/history">View history</Link></div>
        {data.recent.length ? data.recent.map((report) => <Link className="list-row" key={report.id} href={"/results?analysisId=" + report.id}>
          <div className="stack gap-1"><h3>{report.title ?? report.video.title}</h3><p className="meta-line">{report.totalComments.toLocaleString()} fetched · {report.createdAt.toISOString().slice(0, 10)}</p></div>
          <ArrowUpRight size={16} className="accent-text" />
        </Link>) : <p className="notice">Your completed analyses will appear here.</p>}
      </section>}
      {settings.categorization && <section className="panel stack"><h2>Category distribution</h2>
        {data.categoryCounts.length ? data.categoryCounts.map(({ name, count }) => <div className="list-row" key={name}>
          <span className={"pill " + name}>{categoryNames.get(name) ?? labelCategory(name)}</span><span className="meta-line">{count.toLocaleString()} comments</span>
        </div>) : <p className="notice">Category totals will appear after your first classification.</p>}
      </section>}
    </div>}
    <div className="report-grid">
      <section className="panel stack"><h2>Recent comments</h2>
        {data.recentComments.length ? data.recentComments.map((comment) => <article className="list-row" key={comment.id}>
          <div className="stack gap-1 min-w-0"><strong className="text-sm">{comment.author ?? "Unknown author"}</strong><p className="comment-text line-clamp-2">{comment.text}</p></div>
          <Link className="text-link text-sm" href={"/results?analysisId=" + comment.analysisId}>Open analysis</Link>
        </article>) : <p className="notice">No comments in your workspace yet.</p>}
      </section>
      <section className="panel stack">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2>Recent activity</h2><Link className="text-link text-sm" href="/dashboard/notifications">All activity</Link></div>
        {data.activity.length ? data.activity.slice(0, 5).map((entry) => <div className="list-row" key={entry.id}>
          <Link className="text-link text-sm" href={"/results?analysisId=" + entry.analysisId}>{entry.analysis.title ?? "Analysis"}</Link>
          <time className="meta-line" dateTime={entry.createdAt.toISOString()}>{entry.createdAt.toISOString().slice(0, 10)}</time>
        </div>) : <p className="notice">Your analysis activity will appear here.</p>}
      </section>
    </div>
  </div></Workbench>;
}
