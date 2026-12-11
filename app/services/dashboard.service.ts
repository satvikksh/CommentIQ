import { getPlatform } from "./platform";
import { prisma } from "@/lib/prisma";
import { commentMetrics, hasSentiment, publishedReport } from "./report.service";

export async function dashboardData(userId: string) {
  const { features } = await getPlatform();
  const since = new Date();
  since.setUTCMonth(since.getUTCMonth() - 5, 1);
  since.setUTCHours(0, 0, 0, 0);
  const report = { userId, ...publishedReport };
  const [totalAnalyses, videos, recent, aggregate, savedReports, savedAnalyses, bookmarks, activity, notifications, history] = await Promise.all([
    prisma.analysis.count({ where: report }),
    prisma.analysis.groupBy({ by: ["videoId"], where: report }),
    prisma.analysis.findMany({
      where: report, include: { video: true }, orderBy: { createdAt: "desc" }, take: 6,
    }),
    commentMetrics({ analysis: report }),
    prisma.savedReport.count({ where: { userId, analysis: report } }),
    prisma.analysis.count({ where: { ...report, isBookmarked: true } }),
    prisma.commentBookmark.count({ where: { userId, analysis: report } }),
    prisma.history.findMany({
      where: { userId, analysis: report }, include: { analysis: { select: { title: true } } }, orderBy: { createdAt: "desc" }, take: 10,
    }),
    prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: 30 }),
    prisma.analysis.findMany({
      where: { ...report, createdAt: { gte: since } }, orderBy: { createdAt: "asc" },
      select: { id: true, createdAt: true },
    }),
  ]);

  const [recentComments, trendCounts] = await Promise.all([
    prisma.comment.findMany({
      where: { analysis: report }, orderBy: { publishedAt: "desc" }, take: 5,
      select: { id: true, analysisId: true, author: true, text: true, category: true, sentiment: true },
    }),
    history.length ? prisma.comment.groupBy({
      by: ["analysisId", "sentiment"], where: {
        ...hasSentiment, analysisId: { isSet: true, not: null }, analysis: { ...report, createdAt: { gte: since } },
      }, _count: { _all: true },
    }) : [],
  ]);
  const { fetched, classified, sentimentCounts, categoryCounts } = aggregate;
  const monthKey = (date: Date) => date.toISOString().slice(0, 7);
  const dates = new Map(history.map(({ id, createdAt }) => [id, monthKey(createdAt)]));
  const trends = new Map<string, { month: string; Positive: number; Negative: number; Neutral: number }>();
  if (history.length) for (let offset = 0; offset < 6; offset++) {
    const date = new Date(since);
    date.setUTCMonth(date.getUTCMonth() + offset);
    trends.set(monthKey(date), {
      month: new Intl.DateTimeFormat("en", { month: "short", timeZone: "UTC" }).format(date),
      Positive: 0, Negative: 0, Neutral: 0,
    });
  }
  for (const row of trendCounts) {
    const month = row.analysisId && trends.get(dates.get(row.analysisId) ?? "");
    if (month && row.sentiment && Object.hasOwn(sentimentCounts, row.sentiment)) month[row.sentiment as keyof typeof sentimentCounts] += row._count._all;
  }
  return {
    stats: { totalAnalyses, videosAnalyzed: videos.length, fetched, classified: features.sentiment || features.categorization ? classified : 0,
      savedReports: features.reports ? savedReports : 0, savedAnalyses: features.bookmarks ? savedAnalyses : 0, bookmarks: features.bookmarks ? bookmarks : 0 },
    recent: features.history ? recent.map((item) => ({ ...item, ...(features.summary ? {} : { summary: null, aiMetadata: null,
      keywords: null, featureRequests: null, bugReports: null, questions: null, complaints: null, spam: null, recommendations: null }),
      overallSentiment: features.sentiment ? item.overallSentiment : null })) : [],
    activity, notifications, recentComments: recentComments.map((comment) => ({
      ...comment, category: features.categorization ? comment.category : null, sentiment: features.sentiment ? comment.sentiment : null,
    })),
    sentimentCounts: features.sentiment ? sentimentCounts : { Positive: 0, Negative: 0, Neutral: 0 },
    trends: features.sentiment ? [...trends.values()] : [],
    categoryCounts: features.categorization ? categoryCounts.sort((a, b) => b.count - a.count) : [],
  };
}
