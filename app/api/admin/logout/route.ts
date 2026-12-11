import { randomUUID } from "node:crypto";
import { audit } from "@/services/admin-audit";
import type { NextRequest } from "next/server";
import { billingFailure, billingJson } from "@/lib/billing-http";
import { readAdminSession, requireAdminOrigin, setAdminCookie } from "@/lib/admin/session";
import { prisma } from "@/lib/prisma";

export async function POST(req: NextRequest) {
  try {
    requireAdminOrigin(req);
    const admin = await readAdminSession(req);
    if (admin) await prisma.$transaction(async (tx) => {
      const removed = await tx.adminSession.deleteMany({ where: { id: admin.id } });
      if (removed.count) await audit(tx, { actor: admin.email, requestId: randomUUID(), action: "ADMIN_SIGN_OUT", target: "admin", reason: "Administrator signed out" });
    });
    const response = billingJson({ success: true });
    setAdminCookie(response);
    return response;
  } catch (error) { return billingFailure(error); }
}

