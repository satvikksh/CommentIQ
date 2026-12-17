import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { sentiments } from "@/lib/analysis-contract";
import type { Platform } from "@/lib/platform-contract";
import { getPlatform } from "./platform";
import { objectIdPattern } from "@/lib/request-policy";

export const publishedStatuses = ["completed", "incomplete"];
export const publishedReport = { status: { in: publishedStatuses } };
export type ReportIdentity = { userId?: string | null; guestId?: string | null };
export const commentFilters = z.object({
  search: z.string().trim().max(200).default(""),
  category: z.string().trim().max(100).default(""),
  sentiment: z.enum(["", "Positive", "Negative", "Neutral", "unclassified"]).default(""),
  sort: z.enum(["newest", "oldest", "likes"]).default("likes"),
});
export type CommentFilters = z.infer<typeof commentFilters>;
export const commentPaging = commentFilters.extend({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export function reportAccess(settings: Platform, isGuest: boolean) {
  return {
    categories: settings.features.categorization && (!isGuest || settings.guest.categories),
    sentiment: settings.features.sentiment,
    summary: settings.features.summary && (!isGuest || settings.guest.summary),
    export: !isGuest || settings.guest.export,
    search: settings.features.search, filtering: settings.features.filtering,
    bookmarks: settings.features.bookmarks, reports: settings.features.reports, history: settings.features.history,
  };
}

export type ReportAccess = ReturnType<typeof reportAccess>;

export function reportFilters(input: CommentFilters, access: ReportAccess) {
  if ((!access.search && input.search) || (!access.categories && input.category) || (!access.sentiment && input.sentiment) ||
      (!access.filtering && (input.category || input.sentiment || input.sort !== "likes"))) return null;
  return input;
}

export function visibleComment<T extends { category: string | null; sentiment: string | null; classificationStatus: string | null; tags: unknown }>(
  comment: T, access: ReportAccess,
): T {
  return { ...comment, category: access.categories ? comment.category : null, sentiment: access.sentiment ? comment.sentiment : null,
    tags: access.categories ? comment.tags : [], classificationStatus: access.categories || access.sentiment ? comment.classificationStatus : null };
}

export function visibleReport<T extends Awaited<ReturnType<typeof getOwnedReport>>>(report: NonNullable<T>, access: ReportAccess) {
  const summaryFields = ["keywords", "featureRequests", "bugReports", "questions", "complaints", "spam", "recommendations"] as const;
  const metadata = report.aiMetadata as Prisma.JsonObject | null;
  return {
    ...report, categories: access.categories ? report.categories : [], overallSentiment: access.sentiment ? report.overallSentiment : null,
    summary: access.summary ? report.summary : null,
    aiMetadata: access.summary && access.sentiment ? report.aiMetadata : {
      collectionIssue: metadata?.collectionIssue ?? null, classificationIssue: metadata?.classificationIssue ?? null,
      ...(access.summary && { summaryIssue: metadata?.summaryIssue ?? null }),
      ...(access.sentiment && { statistics: metadata?.statistics ?? null }),
      ...(access.summary && Object.fromEntries(Object.entries(metadata ?? {}).filter(([key]) => key !== "statistics"))),
    },
    ...(!access.summary && Object.fromEntries(summaryFields.map((key) => [key, null]))),
  };
}

export async function getOwnedReport(id: string, owner: ReportIdentity, settings?: Platform) {
  if (!objectIdPattern.test(id)) return null;
  const ownership: Prisma.AnalysisWhereInput[] = [];
  if (owner.userId) ownership.push({ userId: owner.userId });
  if (owner.guestId && (settings ?? await getPlatform()).guest.reports) ownership.push({ guestId: owner.guestId, userId: null });
  if (ownership.length === 0) return null;
  return prisma.analysis.findFirst({
    where: { id, ...publishedReport, OR: ownership }, include: { video: true, categories: true },
  });
}

function missingClassification(field: "category" | "sentiment"): Prisma.CommentWhereInput {
  return { OR: [
    { classificationStatus: { in: ["unclassified", "pending"] } }, { [field]: { equals: "unclassified", mode: "insensitive" } },
    { [field]: null }, { [field]: { isSet: false } }, { [field]: "" },
    ...(field === "sentiment" ? [{ sentiment: { notIn: [...sentiments], mode: "insensitive" as const } }] : []),
  ] };
}

export function filterComments(analysisId: string, filters: CommentFilters) {
  const conditions: Prisma.CommentWhereInput[] = [{ analysisId }];
  if (filters.search) conditions.push({
    OR: [{ text: { contains: filters.search, mode: "insensitive" } }, { author: { contains: filters.search, mode: "insensitive" } }],
  });
  if (filters.category) conditions.push(filters.category.toLowerCase() === "unclassified" ?
    missingClassification("category") :
    { AND: [hasCategory, { category: { equals: filters.category, mode: "insensitive" } }] });
  if (filters.sentiment) conditions.push(filters.sentiment === "unclassified" ? missingClassification("sentiment") :
    { AND: [hasSentiment, { sentiment: { equals: filters.sentiment, mode: "insensitive" } }] });
  const direction = filters.sort === "oldest" ? "asc" : "desc";
  const orderBy: Prisma.CommentOrderByWithRelationInput[] = [{ publishedAt: direction }, { id: direction }];
  if (filters.sort === "likes") orderBy.unshift({ likeCount: "desc" });
  return { where: { AND: conditions } satisfies Prisma.CommentWhereInput, orderBy };
}

export const publicCommentFields = {
  id: true, youtubeId: true, author: true, authorImage: true, authorChannelId: true, parentId: true,
  text: true, category: true, sentiment: true, language: true, tags: true, classificationStatus: true,
  likeCount: true, replyCount: true, publishedAt: true, sourceUpdatedAt: true,
} satisfies Prisma.CommentSelect;

const classifiedStatus = { OR: [{ classificationStatus: null }, { classificationStatus: { isSet: false } },
  { classificationStatus: { notIn: ["unclassified", "pending"] } }] } satisfies Prisma.CommentWhereInput;
const hasCategory = { AND: [classifiedStatus, { category: { notIn: ["", "unclassified"], mode: "insensitive" } }, { category: { not: null } }, { category: { isSet: true } }] } satisfies Prisma.CommentWhereInput;
export const hasSentiment = { AND: [classifiedStatus, { sentiment: { in: [...sentiments], mode: "insensitive" } }] } satisfies Prisma.CommentWhereInput;

export async function commentMetrics(scope: Prisma.CommentWhereInput) {
  const [fetched, classified, categoryRows, sentimentRows] = await Promise.all([
    prisma.comment.count({ where: scope }),
    prisma.comment.count({ where: { AND: [scope, { OR: [hasCategory, hasSentiment] }] } }),
    prisma.comment.groupBy({ by: ["category"], where: { AND: [scope, hasCategory] }, _count: { _all: true } }),
    prisma.comment.groupBy({ by: ["sentiment"], where: { AND: [scope, hasSentiment] }, _count: { _all: true } }),
  ]);
  const sentimentCounts = { Positive: 0, Negative: 0, Neutral: 0 };
  for (const row of sentimentRows) {
    const key = sentiments.find((value) => value.toLowerCase() === row.sentiment?.toLowerCase());
    if (key) sentimentCounts[key] += row._count._all;
  }
  const merged = new Map<string, number>();
  for (const row of categoryRows) {
    if (row.category) {
      const id = row.category.toLowerCase();
      merged.set(id, (merged.get(id) ?? 0) + row._count._all);
    }
  }
  const categoryCounts = [...merged].map(([name, count]) => ({ name, count }));
  const uncategorized = fetched - categoryCounts.reduce((sum, { count }) => sum + count, 0);
  return { fetched, classified, sentimentCounts, uncategorized, categoryCounts };
}

export const reportMetrics = (analysisId: string) => commentMetrics({ analysisId });
