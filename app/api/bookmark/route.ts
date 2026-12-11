import { getPlatform } from "@/services/platform";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/session";
import { objectIdPattern, readJsonBody, retryDatabase, sameOrigin, stableId } from "@/lib/request-policy";
import { prisma } from "@/lib/prisma";
import { publishedReport } from "@/services/report.service";

const input = z.object({
  analysisId: z.string().regex(objectIdPattern),
  commentId: z.string().regex(objectIdPattern).optional(),
  bookmarked: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ success: false, error: "Request origin is not allowed." }, { status: 403 });
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ success: false, error: "Sign in to save bookmarks." }, { status: 401 });
  if (!(await getPlatform()).features.bookmarks) return NextResponse.json({ success: false, error: "This feature is currently unavailable." }, { status: 403 });
  const parsed = input.safeParse(await readJsonBody(req));
  if (!parsed.success) return NextResponse.json({ success: false, error: "Invalid bookmark request." }, { status: 400 });
  const { analysisId, commentId, bookmarked } = parsed.data;
  const data = await retryDatabase(() => prisma.$transaction(async (tx) => {
    const report = await tx.analysis.findFirst({ where: { id: analysisId, userId: user.id, ...publishedReport } });
    if (!report) return null;
    if (!commentId) {
      const saved = bookmarked ?? !report.isBookmarked;
      await tx.analysis.update({ where: { id: report.id }, data: { isBookmarked: saved } });
      return { bookmarked: saved, isBookmarked: saved };
    }
    const comment = await tx.comment.findFirst({ where: { id: commentId, analysisId }, select: { id: true } });
    if (!comment) return null;
    // Write the report in the transaction so deleting it cannot race bookmark creation.
    await tx.analysis.update({ where: { id: analysisId }, data: { updatedAt: new Date() } });
    const id = stableId("bookmark", user.id, commentId);
    const saved = bookmarked ?? !await tx.commentBookmark.findUnique({ where: { id } });
    if (saved) await tx.commentBookmark.upsert({ where: { id }, create: { id, userId: user.id, analysisId, commentId }, update: {} });
    else await tx.commentBookmark.deleteMany({ where: { id, userId: user.id } });
    return { bookmarked: saved };
  }));
  return data ? NextResponse.json({ success: true, data }) :
    NextResponse.json({ success: false, error: "Analysis or comment not found." }, { status: 404 });
}
