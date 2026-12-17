import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { readGuest } from "@/lib/anonymousUsage";
import { getSessionUser } from "@/lib/auth/session";
import { isPrismaValidationError, prismaValidationDetails } from "@/lib/analysis-database";
import { BillingProblem } from "@/lib/billing-error";
import { objectIdPattern, rateAllowed, readJsonBody, requestIp, sameOrigin } from "@/lib/request-policy";
import { AnalysisProblem, enqueueAnalysisRecovery, jobProgress } from "@/services/analysis-job";

const input = z.object({ analysisId: z.string().regex(objectIdPattern), mode: z.enum(["classification", "summary"]) });

export async function POST(req: NextRequest) {
  try {
    if (!sameOrigin(req)) throw new AnalysisProblem("Request origin is not allowed.", 403);
    const request = input.safeParse(await readJsonBody(req));
    if (!request.success) throw new AnalysisProblem("Invalid analysis retry.", 400);
    const user = await getSessionUser(req);
    const guest = readGuest(req.cookies);
    const owner = user ? { userId: user.id } : guest ? { guest } : null;
    if (!owner) throw new AnalysisProblem("Sign in or open the report with its original guest session.", 401);
    const ip = requestIp(req);
    const allowed = await Promise.all([
      rateAllowed("analysis-recovery-owner", owner.userId ?? owner.guest.id, 12, 3600),
      ip ? rateAllowed("analysis-recovery-ip", ip, 45, 3600) : true,
    ]);
    if (allowed.includes(false)) throw new AnalysisProblem("Too many retries. Try again in an hour.", 429);
    const job = jobProgress(await enqueueAnalysisRecovery(owner, request.data.analysisId, request.data.mode));
    return NextResponse.json({ success: true, job }, { status: job.finishedAt || job.resumeAvailable ? 200 : 202 });
  } catch (error) {
    if (error instanceof AnalysisProblem || error instanceof BillingProblem) {
      return NextResponse.json({ success: false, error: error.message, code: error.code }, { status: error.status });
    }
    if (isPrismaValidationError(error)) {
      console.error("[CommentIQ analysis] Prisma validation failed " + JSON.stringify(prismaValidationDetails(error)));
      return NextResponse.json({ success: false, error: "The server rejected an analysis database operation.", code: "PRISMA_VALIDATION_ERROR" }, { status: 500 });
    }
    console.error("Analysis retry unavailable", error instanceof Error ? error.name : "Unknown error");
    return NextResponse.json({ success: false, error: "Could not start this retry. Try again shortly." }, { status: 503 });
  }
}
