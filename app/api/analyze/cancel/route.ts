import { z } from "zod";
import type { NextRequest } from "next/server";
import { billingFailure, billingJson } from "@/lib/billing-http";
import { BillingProblem } from "@/lib/billing-error";
import { getSessionUser } from "@/lib/auth/session";
import { readGuest } from "@/lib/anonymousUsage";
import { readJsonBody, sameOrigin } from "@/lib/request-policy";
import { cancelAnalysis, jobProgress } from "@/services/analysis-job";

export async function POST(req: NextRequest) {
  try {
    if (!sameOrigin(req)) throw new BillingProblem("Request origin is not allowed.", 403);
    const input = z.object({ jobId: z.uuid() }).safeParse(await readJsonBody(req));
    if (!input.success) throw new BillingProblem("Invalid analysis job.", 400);
    const user = await getSessionUser(req);
    const guest = readGuest(req.cookies);
    if (!user && !guest) throw new BillingProblem("Analysis job not found.", 404);
    const job = await cancelAnalysis(input.data.jobId, user ? { userId: user.id } : { guest: guest! });
    if (!job) throw new BillingProblem("Analysis job not found.", 404);
    return billingJson({ success: true, job: jobProgress(job) });
  } catch (error) { return billingFailure(error); }
}
