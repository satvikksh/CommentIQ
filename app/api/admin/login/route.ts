import type { NextRequest } from "next/server";
import { z } from "zod";
import { billingFailure, billingJson } from "@/lib/billing-http";
import { BillingProblem } from "@/lib/billing-error";
import { readJsonBody } from "@/lib/request-policy";
import { adminLogin, setAdminCookie } from "@/lib/admin/session";

export async function POST(req: NextRequest) {
  try {
    const parsed = z.object({ email: z.email(), password: z.string().min(1).max(72) }).safeParse(await readJsonBody(req));
    if (!parsed.success) throw new BillingProblem("Invalid administrator credentials.", 401);
    const token = await adminLogin(req, parsed.data.email, parsed.data.password);
    const response = billingJson({ success: true });
    setAdminCookie(response, token);
    return response;
  } catch (error) { return billingFailure(error); }
}

