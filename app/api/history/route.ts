import { getPlatform } from "@/services/platform";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSessionUser } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma";
import { publishedStatuses } from "@/services/report.service";

const query = z.object({
  search: z.string().trim().max(200).optional(),
  sort: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(15),
  bookmarked: z.enum(["true", "false"]).optional(),
  status: z.enum(["completed", "incomplete"]).optional(),
});

export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ success: false, error: "Sign in to continue." }, { status: 401 });
  const { features } = await getPlatform();
  if (!features.history) return NextResponse.json({ success: false, error: "This feature is currently unavailable." }, { status: 403 });
  const input = query.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!input.success) return NextResponse.json({ success: false, error: "Invalid history filters." }, { status: 400 });
  const { search, sort, page, limit, bookmarked, status } = input.data;
  if ((!features.search && search) || (!features.filtering && (status || sort !== "desc")) || (!features.bookmarks && bookmarked === "true")) {
    return NextResponse.json({ success: false, error: "These filters are unavailable." }, { status: 403 });
  }
  const where = {
    userId: user.id, status: status ?? { in: publishedStatuses },
    ...(bookmarked === "true" ? { isBookmarked: true } : {}),
    ...(search ? { OR: [
      { title: { contains: search, mode: "insensitive" as const } },
      ...(features.summary ? [{ summary: { contains: search, mode: "insensitive" as const } }] : []),
      { video: { title: { contains: search, mode: "insensitive" as const } } },
    ] } : {}),
  };
  const [data, total] = await Promise.all([
    prisma.analysis.findMany({
      where, include: { video: true }, orderBy: [{ createdAt: sort }, { id: sort }], skip: (page - 1) * limit, take: limit,
    }),
    prisma.analysis.count({ where }),
  ]);
  const rows = data.map((row) => ({ ...row, ...(features.summary ? {} : {
    summary: null, aiMetadata: null, keywords: null, featureRequests: null, bugReports: null, questions: null, complaints: null, spam: null, recommendations: null,
  }), isBookmarked: features.bookmarks && row.isBookmarked, overallSentiment: features.sentiment ? row.overallSentiment : null }));
  return NextResponse.json({ success: true, data: rows, meta: { total, page, limit } });
}
