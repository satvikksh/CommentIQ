import { getPlatform } from "@/services/platform";
import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { reportOwner } from "@/lib/auth/report-owner";
import { prisma } from "@/lib/prisma";
import { commentPaging, filterComments, getOwnedReport, publicCommentFields, reportAccess, reportFilters, visibleComment, visibleReport } from "@/services/report.service";
import { objectIdPattern, retryDatabase, sameOrigin } from "@/lib/request-policy";

interface Context { params: Promise<{ id: string }> }

export async function GET(req: NextRequest, { params }: Context) {
  const { id } = await params;
  const owner = await reportOwner(req);
  const settings = await getPlatform();
  const owned = await getOwnedReport(id, owner, settings);
  const access = reportAccess(settings, !owned?.userId);
  const report = owned && visibleReport(owned, access);
  if (!report) return NextResponse.json({ success: false, error: "Analysis not found." }, { status: 404 });
  const query = commentPaging.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!query.success) return NextResponse.json({ success: false, error: "Invalid comment filters." }, { status: 400 });
  const { page, limit } = query.data;
  const permitted = reportFilters(query.data, access);
  if (!permitted) return NextResponse.json({ success: false, error: "These filters are currently unavailable." }, { status: 403 });
  const filter = filterComments(id, permitted);
  const [comments, total] = await Promise.all([
    prisma.comment.findMany({ ...filter, select: publicCommentFields, skip: (page - 1) * limit, take: limit }),
    prisma.comment.count({ where: filter.where }),
  ]);
  const bookmarks = access.bookmarks && owner.userId && comments.length ? await prisma.commentBookmark.findMany({
    where: { userId: owner.userId, analysisId: id, commentId: { in: comments.map(({ id }) => id) } },
    select: { commentId: true },
  }) : [];
  const saved = new Set(bookmarks.map(({ commentId }) => commentId));
  const { title, summary, overallSentiment, video, categories, createdAt, totalComments, classifiedCount, aiMetadata, status, isBookmarked } = report;
  return NextResponse.json({
    success: true,
    data: {
      id, title, summary, overallSentiment, video: report.videoSnapshot ?? video, categories, createdAt,
      totalComments, classifiedCount, aiMetadata, status, isBookmarked: access.bookmarks && isBookmarked,
      comments: comments.map((comment) => ({ ...visibleComment(comment, access), bookmarked: saved.has(comment.id) })),
    },
    meta: { page, limit, total },
  });
}

export async function DELETE(req: NextRequest, { params }: Context) {
  if (!sameOrigin(req)) return NextResponse.json({ success: false, error: "Request origin is not allowed." }, { status: 403 });
  const user = await getSessionUser(req);
  const { id } = await params;
  if (!user) return NextResponse.json({ success: false, error: "Sign in to continue." }, { status: 401 });
  if (!(await getPlatform()).features.history) return NextResponse.json({ success: false, error: "Analysis history is currently unavailable." }, { status: 403 });
  if (!objectIdPattern.test(id)) return NextResponse.json({ success: false, error: "Analysis not found." }, { status: 404 });
  const removed = await retryDatabase(() => prisma.$transaction(async (tx) => {
    const report = await tx.analysis.updateMany({
      where: { id, userId: user.id, status: { in: ["completed", "incomplete", "failed"] } },
      data: { updatedAt: new Date() },
    });
    if (!report.count) return false;
    await tx.commentBookmark.deleteMany({ where: { analysisId: id } });
    await tx.comment.deleteMany({ where: { analysisId: id } });
    await tx.analysisJob.deleteMany({ where: { analysisId: id, userId: user.id } });
    await tx.analysis.delete({ where: { id } });
    return true;
  }));
  return NextResponse.json({ success: removed }, { status: removed ? 200 : 404 });
}
