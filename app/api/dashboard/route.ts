import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { dashboardData } from "@/services/dashboard.service";
import { prisma } from "@/lib/prisma";
import { sameOrigin } from "@/lib/request-policy";

export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ success: false, error: "Sign in to continue." }, { status: 401 });
  const data = await dashboardData(user.id);
  return NextResponse.json({ success: true, data: { ...data, user: { name: user.name, email: user.email, image: user.image } } });
}

export async function PATCH(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ success: false, error: "Request origin is not allowed." }, { status: 403 });
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ success: false, error: "Sign in to continue." }, { status: 401 });
  await prisma.notification.updateMany({ where: { userId: user.id, isRead: false }, data: { isRead: true } });
  return NextResponse.json({ success: true });
}
