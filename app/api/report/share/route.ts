import { getPlatform } from "@/services/platform";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/session";
import { objectIdPattern, readJsonBody, retryDatabase, sameOrigin, stableId } from "@/lib/request-policy";
import { prisma } from "@/lib/prisma";
import { publishedReport } from "@/services/report.service";

const input = z.object({ analysisId: z.string().regex(objectIdPattern), name: z.string().trim().min(1).max(100).optional() });

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ success: false, error: "Request origin is not allowed." }, { status: 403 });
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ success: false, error: "Sign in to save this report." }, { status: 401 });
  if (!(await getPlatform()).features.reports) return NextResponse.json({ success: false, error: "This feature is currently unavailable." }, { status: 403 });
  const parsed = input.safeParse(await readJsonBody(req));
  if (!parsed.success) return NextResponse.json({ success: false, error: "Invalid report request." }, { status: 400 });
  const analysisId = parsed.data.analysisId;
  const saved = await retryDatabase(() => prisma.$transaction(async (tx) => {
    const analysis = await tx.analysis.findFirst({ where: { id: analysisId, userId: user.id, ...publishedReport } });
    if (!analysis) return null;
    await tx.analysis.update({ where: { id: analysisId }, data: { updatedAt: new Date() } });
    const id = stableId("report", user.id, analysisId);
    return tx.savedReport.upsert({
      where: { id }, update: parsed.data.name ? { name: parsed.data.name } : {},
      create: { id, userId: user.id, analysisId, name: parsed.data.name ?? analysis.title ?? "Analysis report" },
    });
  }));
  if (!saved) return NextResponse.json({ success: false, error: "Analysis not found." }, { status: 404 });
  const shareUrl = new URL("/report/" + saved.id, process.env.BETTER_AUTH_URL || req.nextUrl.origin).href;
  return NextResponse.json({ success: true, data: { id: saved.id, shareUrl } });
}
