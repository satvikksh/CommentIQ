import { NextRequest } from "next/server";

import { auth } from "@/app/lib/auth/auth";
import { prisma } from "@/lib/prisma";

export async function accountForSession(headers: Headers) {
  const session = await auth.api.getSession({
    headers,
  });

  if (!session?.user) {
    return null;
  }

  const account = await prisma.user.findUnique({ where: { id: session.user.id }, select: {
    suspendedAt: true, analysisRestricted: true, rechargeRestricted: true,
  } });
  if (!account || account.suspendedAt) return null;
  return { ...session.user, ...account };
}

export const getSessionUser = (req: NextRequest) => accountForSession(req.headers);
