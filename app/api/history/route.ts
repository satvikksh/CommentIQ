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
  const input = query.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!input.success) return NextResponse.json({ success: false, error: "Invalid history filters." }, { status: 400 });
  const { search, sort, page, limit, bookmarked, status } = input.data;
  const where = {
    userId: user.id, status: status ?? { in: publishedStatuses },
    ...(bookmarked === "true" ? { isBookmarked: true } : {}),
    ...(search ? { OR: [
      { title: { contains: search, mode: "insensitive" as const } },
      { summary: { contains: search, mode: "insensitive" as const } },
      { video: { title: { contains: search, mode: "insensitive" as const } } },
    ] } : {}),
  };
  const [data, total] = await Promise.all([
    prisma.analysis.findMany({
      where, include: { video: true }, orderBy: [{ createdAt: sort }, { id: sort }], skip: (page - 1) * limit, take: limit,
    }),
    prisma.analysis.count({ where }),
  ]);
  return NextResponse.json({ success: true, data, meta: { total, page, limit } });
}
