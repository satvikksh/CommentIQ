import type { NextRequest } from "next/server";
import { z } from "zod";
import { billingFailure, billingJson } from "@/lib/billing-http";
import { BillingProblem } from "@/lib/billing-error";
import { readJsonBody } from "@/lib/request-policy";
import { adminAuthDebug, adminLogin, setAdminCookie } from "@/lib/admin/session";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    const parsed = z.object({ email: z.string().trim().max(254).pipe(z.email()), password: z.string().min(1).max(72) }).safeParse(await readJsonBody(req));
    if (!parsed.success) {
      adminAuthDebug("request_body");
      throw new BillingProblem("Invalid administrator credentials.", 401);
    }
    const token = await adminLogin(req, parsed.data.email, parsed.data.password);
    const response = billingJson({ success: true });
    setAdminCookie(response, token);
    return response;
  } catch (error) {
    if (error instanceof BillingProblem) return billingFailure(error);
    console.error("Administrator sign-in could not be completed", error instanceof Error ? error.name : "Unknown error");
    return billingJson({ success: false, error: "Administrator sign-in is temporarily unavailable." }, 503);
  }
}

