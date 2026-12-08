import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { prisma } from "@/lib/prisma";
import { readJsonBody, retryDatabase, sameOrigin } from "@/lib/request-policy";
import { settingsSchema } from "@/lib/preferences";

export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ success: false, error: "Sign in to continue." }, { status: 401 });
  const settings = await prisma.settings.findUnique({ where: { userId: user.id } });
  return NextResponse.json({
    success: true, data: settings ?? {
      theme: "system", notifications: true, emailNotifications: true, aiPreferences: {}, exportPreferences: { format: "csv" },
    },
  });
}

export async function PUT(req: NextRequest) {
  if (!sameOrigin(req)) return NextResponse.json({ success: false, error: "Request origin is not allowed." }, { status: 403 });
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ success: false, error: "Sign in to continue." }, { status: 401 });
  const input = settingsSchema.safeParse(await readJsonBody(req));
  if (!input.success) return NextResponse.json({ success: false, error: "Invalid preference values." }, { status: 400 });
  const updated = await retryDatabase(() => prisma.settings.upsert({
    where: { userId: user.id }, create: { userId: user.id, ...input.data }, update: input.data,
  }));
  return NextResponse.json({ success: true, data: updated });
}
