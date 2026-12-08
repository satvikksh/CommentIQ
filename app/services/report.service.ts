import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { sentiments } from "@/lib/analysis-contract";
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

export async function getOwnedReport(id: string, owner: ReportIdentity) {
  if (!objectIdPattern.test(id)) return null;
  const ownership: Prisma.AnalysisWhereInput[] = [];
  if (owner.userId) ownership.push({ userId: owner.userId });
  if (owner.guestId) ownership.push({ guestId: owner.guestId, userId: null });
  if (ownership.length === 0) return null;
  return prisma.analysis.findFirst({
    where: { id, ...publishedReport, OR: ownership }, include: { video: true, categories: true },
  });
}

function missingClassification(field: "category" | "sentiment"): Prisma.CommentWhereInput {
  return { OR: [
    { classificationStatus: "unclassified" }, { [field]: null }, { [field]: { isSet: false } }, { [field]: "" },
    ...(field === "sentiment" ? [{ sentiment: { notIn: [...sentiments], mode: "insensitive" as const } }] : []),
  ] };
}

export function filterComments(analysisId: string, filters: CommentFilters) {
  const conditions: Prisma.CommentWhereInput[] = [{ analysisId }];
  if (filters.search) conditions.push({
    OR: [{ text: { contains: filters.search, mode: "insensitive" } }, { author: { contains: filters.search, mode: "insensitive" } }],
  });
  if (filters.category) conditions.push(filters.category === "unclassified" ?
    { OR: [missingClassification("category"), missingClassification("sentiment")] } :
    { category: { equals: filters.category, mode: "insensitive" }, ...hasSentiment });
  if (filters.sentiment) conditions.push(filters.sentiment === "unclassified" ? missingClassification("sentiment") :
    { sentiment: { equals: filters.sentiment, mode: "insensitive" } });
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

const hasCategory = { AND: [{ category: { isSet: true } }, { category: { notIn: [""] } }, { category: { not: null } }] } satisfies Prisma.CommentWhereInput;
export const hasSentiment = { sentiment: { in: [...sentiments], mode: "insensitive" } } satisfies Prisma.CommentWhereInput;

export async function commentMetrics(scope: Prisma.CommentWhereInput) {
  const [fetched, classified, categoryRows, sentimentRows] = await Promise.all([
    prisma.comment.count({ where: scope }),
    prisma.comment.count({ where: { AND: [scope, hasCategory, hasSentiment] } }),
    prisma.comment.groupBy({ by: ["category"], where: { AND: [scope, hasCategory, hasSentiment] }, _count: { _all: true } }),
    prisma.comment.groupBy({ by: ["sentiment"], where: { AND: [scope, hasSentiment] }, _count: { _all: true } }),
  ]);
  const sentimentCounts = { Positive: 0, Negative: 0, Neutral: 0 };
  for (const row of sentimentRows) {
    const key = sentiments.find((value) => value.toLowerCase() === row.sentiment?.toLowerCase());
    if (key) sentimentCounts[key] += row._count._all;
  }
  const categoryCounts = categoryRows.flatMap((row) => row.category ? [{ name: row.category, count: row._count._all }] : []);
  const uncategorized = fetched - categoryCounts.reduce((sum, { count }) => sum + count, 0);
  return { fetched, classified, sentimentCounts, uncategorized, categoryCounts };
}

export const reportMetrics = (analysisId: string) => commentMetrics({ analysisId });
