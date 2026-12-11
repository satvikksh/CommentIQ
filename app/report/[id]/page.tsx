import { getPlatform } from "@/services/platform";
import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/server";
import { prisma } from "@/lib/prisma";
import { objectIdPattern } from "@/lib/request-policy";
import { publishedReport } from "@/services/report.service";

export default async function Report({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  if (!(await getPlatform()).features.reports) return notFound();
  const { id } = await params;
  if (!objectIdPattern.test(id)) notFound();
  const saved = await prisma.savedReport.findFirst({
    where: { id, userId: user.id, analysis: { userId: user.id, ...publishedReport } }, select: { analysisId: true },
  });
  if (!saved) notFound();
  redirect("/results?analysisId=" + saved.analysisId);
}
