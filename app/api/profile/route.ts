import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma";
import { readJsonBody, sameOrigin } from "@/lib/request-policy";
import { profileSchema } from "@/lib/preferences";

const select = { id: true, name: true, email: true, image: true, createdAt: true, updatedAt: true };

export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ success: false, error: "Sign in to continue." }, { status: 401 });
  return NextResponse.json({ success: true, data: await prisma.user.findUnique({ where: { id: user.id }, select }) });
}

export async function PUT(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ success: false, error: "Request origin is not allowed." }, { status: 403 });
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ success: false, error: "Sign in to continue." }, { status: 401 });
  const parsed = profileSchema.safeParse(await readJsonBody(req));
  if (!parsed.success) return NextResponse.json({ success: false, error: parsed.error.issues[0].message }, { status: 400 });
  const data = await prisma.user.update({ where: { id: user.id }, data: parsed.data, select });
  return NextResponse.json({ success: true, data });
}
