import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { AnalysisJob } from "@prisma/client";
import { getSessionUser } from "@/lib/auth/session";
import { readGuest, setGuestCookie } from "@/lib/anonymousUsage";
import { defaultOptions, insightOptions } from "@/lib/analysis-contract";
import { extractVideoId } from "@/lib/youtube/extractVideoId";
import { getVideo } from "@/lib/youtube/getVideo";
import { YouTubeRequestError } from "@/lib/youtube/errors";
import { rateAllowed, readJsonBody, requestIp, sameOrigin } from "@/lib/request-policy";
import { analysisPrisma as prisma, databaseFailure, isPrismaValidationError, prismaValidationDetails, validationPauseMessage } from "@/lib/analysis-database";
import { analysisDebug } from "@/lib/ai/diagnostics";
import { advanceAnalysis, AnalysisProblem, AnalysisStepFailure, cancelAnalysis, enqueueAnalysis, expireJobs, guestUsage, jobOwner, jobProgress } from "@/services/analysis-job";
import { publishedStatuses } from "@/services/report.service";

import { getWallet, publicWallet } from "@/services/token-wallet";
import { BillingProblem } from "@/lib/billing-error";

import { getPlatform } from "@/services/platform";
import { analysisModes } from "@/lib/token-contract";

export const maxDuration = 60;

const requestSchema = z.object({
  url: z.string().trim().min(1).max(2048),
  maxResults: z.coerce.number().int().min(1).max(100000).optional(),
  includeReplies: z.boolean().default(false),
  options: z.array(z.enum(Object.keys(insightOptions) as [string, ...string[]])).max(8).default(defaultOptions),
  idempotencyKey: z.uuid().optional(),
  mode: z.enum(analysisModes).optional(),
  fresh: z.boolean().default(false),
  maxApprovedTokens: z.number().int().min(0).max(2147483647).optional(),
});

function errorResponse(error: unknown, id?: string) {
  const step = error instanceof AnalysisStepFailure ? error : undefined;
  const cause = step ? step.cause : error;
  const jobId = step?.jobId ?? id ?? null;
  const stage = step?.stage ?? null;
  if (cause instanceof YouTubeRequestError) return NextResponse.json({ success: false, error: cause.message, code: cause.code }, { status: cause.status });
  if (isPrismaValidationError(cause)) {
    const code = "PRISMA_VALIDATION_ERROR";
    console.error("[CommentIQ analysis] Prisma validation failed " + JSON.stringify({
      jobId, stage, code, ...prismaValidationDetails(cause),
    }));
    return NextResponse.json({
      success: false, error: step?.paused ? validationPauseMessage : "The server rejected an analysis database operation.",
      code, jobId, stage, retryable: false, resumeAvailable: Boolean(step?.paused), retryInMs: 0,
    }, { status: 500 });
  }
  if (cause instanceof AnalysisProblem || cause instanceof BillingProblem) {
    const retryInMs = cause.status === 429 ? 3_600_000 : 0;
    return NextResponse.json({
      success: false, error: cause.message, code: cause.code ?? "ANALYSIS_REQUEST_REJECTED",
      jobId, stage, retryable: retryInMs > 0, retryInMs,
    }, { status: cause.status, ...(retryInMs && { headers: { "Retry-After": "3600" } }) });
  }
  const failure = databaseFailure(cause);
  const retryInMs = failure ? Math.max(250, step?.retryInMs ?? 2500) : 0;
  const code = failure?.code ?? "ANALYSIS_INTERNAL_ERROR";
  console.error("[CommentIQ analysis] request failed", {
    jobId, stage, code, prismaCode: failure?.prismaCode, type: cause instanceof Error ? cause.constructor.name : "Unknown",
  });
  return NextResponse.json({
    success: false, error: failure?.message ?? "An unexpected error interrupted the analysis.",
    code, jobId, stage, retryable: Boolean(failure), retryInMs,
  }, {
    status: failure?.httpStatus ?? 500,
    ...(retryInMs && { headers: { "Retry-After": String(Math.ceil(retryInMs / 1000)) } }),
  });
}

function progressResponse(record: AnalysisJob) {
  const job = jobProgress(record);
  return NextResponse.json({
    success: true, job, jobId: job.id, status: job.status, progress: job.progress,
    processedComments: job.processed, totalComments: job.fetched,
  }, { status: job.finishedAt || job.resumeAvailable ? 200 : 202, headers: { "Cache-Control": "no-store" } });
}

async function identity(req: NextRequest) {
  const user = await getSessionUser(req);
  const guest = readGuest(req.cookies);
  return user ? { userId: user.id } : guest ? { guest } : null;
}

function acceptWorker(req: NextRequest) {
  const secret = process.env.ANALYSIS_WORKER_SECRET;
  const input = req.headers.get("authorization");
  if (!secret || !input) return false;
  const expected = Buffer.from("Bearer " + secret);
  const actual = Buffer.from(input);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("jobId");
  try {
    const owner = await identity(req);
    if (id) {
      if (!owner || !z.uuid().safeParse(id).success) throw new AnalysisProblem("Analysis job not found.", 404);
      const job = await prisma.analysisJob.findFirst({ where: { id, ...jobOwner(owner) } });
      if (!job) throw new AnalysisProblem("Analysis job not found.", 404);
      return progressResponse(job);
    }
    const settings = await getPlatform();
    const rules = { enabled: settings.features.analysis && !settings.features.maintenance,
      guestEnabled: settings.features.guest, registration: settings.features.registration, recharge: settings.features.recharge,
      categorization: settings.features.categorization, sentiment: settings.features.sentiment, summary: settings.features.summary, rates: settings.tokens, limit: settings.guest.attempts,
      min: Math.min(settings.analysis.min, owner?.userId ? settings.analysis.max : settings.guest.maxComments),
      max: owner?.userId ? settings.analysis.max : Math.min(settings.guest.maxComments, settings.analysis.max),
      default: owner?.userId ? settings.analysis.default : Math.min(settings.guest.maxComments, settings.analysis.default),
      replies: settings.analysis.replies };
    if (owner?.userId) {
      await expireJobs({ userId: owner.userId });
      const wallet = publicWallet(await getWallet(owner.userId));
      return NextResponse.json({ success: true, remaining: null, reserved: wallet.reservedBalance, wallet, recent: [], ...rules, ...(await getSessionUser(req))?.analysisRestricted && { enabled: false } });
    }
    if (owner?.guest?.legacyCount) {
      await prisma.guestUsage.upsert({
        where: { id: owner.guest.id }, create: { id: owner.guest.id, completed: owner.guest.legacyCount }, update: {},
      });
    }
    const usage = owner?.guest ? await guestUsage(owner.guest, settings) : { remaining: settings.guest.attempts, reserved: 0 };
    const recent = owner?.guest && settings.guest.reports ? await prisma.analysis.findMany({
      where: { guestId: owner.guest.id, userId: null, status: { in: publishedStatuses } },
      select: { id: true, title: true }, orderBy: { createdAt: "desc" }, take: 5,
    }) : [];
    const response = NextResponse.json({
      success: true, remaining: usage.remaining, reserved: usage.reserved, recent, ...rules,
    });
    if (!owner || owner.guest?.legacyCount) setGuestCookie(response, owner?.guest?.id);
    return response;
  } catch (error) {
    return errorResponse(error, id && z.uuid().safeParse(id).success ? id : undefined);
  }
}

export async function POST(req: NextRequest) {
  try {
    if (!sameOrigin(req)) throw new AnalysisProblem("Request origin is not allowed.", 403);
    const parsed = requestSchema.safeParse(await readJsonBody(req));
    if (!parsed.success) throw new AnalysisProblem("Enter a valid YouTube video and a comment limit from 1 to 100,000.", 400);
    const videoId = extractVideoId(parsed.data.url);
    if (!videoId) throw new AnalysisProblem("Enter a supported YouTube URL or an 11-character video ID.", 400);
    const key = req.headers.get("idempotency-key") ?? parsed.data.idempotencyKey;
    if (!key || !z.uuid().safeParse(key).success) throw new AnalysisProblem("A valid idempotency key is required.", 400);
    const owner = await identity(req);
    if (!owner) {
      const response = NextResponse.json({
        success: false, error: "A guest session has been initialized. Retry the request.", code: "GUEST_SESSION_REQUIRED",
      }, { status: 428 });
      setGuestCookie(response);
      return response;
    }
    const current = await prisma.analysisJob.findFirst({ where: { id: key, ...jobOwner(owner) }, select: { id: true } });
    if (!current) {
      const ip = requestIp(req);
      const rateChecks = await Promise.all([
        rateAllowed("analysis-owner", owner.userId ?? owner.guest.id, owner.userId ? 30 : 15, 3600),
        ip ? rateAllowed("analysis-ip", ip, 60, 3600) : true,
      ]);
      if (rateChecks.includes(false)) throw new AnalysisProblem("Too many new analyses. Try again in an hour.", 429, "RATE_LIMITED");
      if (parsed.data.mode) {
        const video = await getVideo(videoId);
        if (video.comments === 0) throw new AnalysisProblem("This video has no public comments.", 400, "NO_COMMENTS");
        if (video.comments !== null && parsed.data.maxResults && parsed.data.maxResults > video.comments) {
          throw new AnalysisProblem("Choose a comment count within the available video comments.", 400, "COMMENT_LIMIT");
        }
      }
    }
    const job = await enqueueAnalysis(owner, {
      key, videoId, videoKind: /youtube\.com\/(shorts|live)\//i.exec(parsed.data.url)?.[1]?.toLowerCase(), maxResults: parsed.data.maxResults, includeReplies: parsed.data.includeReplies,
      options: [...new Set(parsed.data.options)].sort(),
      mode: parsed.data.mode, fresh: parsed.data.fresh,
      maxApprovedTokens: parsed.data.maxApprovedTokens,
    });
    return progressResponse(job);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(req: NextRequest) {
  const started = Date.now();
  const requested = z.uuid().safeParse(req.nextUrl.searchParams.get("jobId"));
  const id = requested.success ? requested.data : undefined;
  const worker = acceptWorker(req);
  analysisDebug("PATCH received", { job: id, worker });
  try {
    if (worker) {
      const job = await advanceAnalysis();
      return NextResponse.json({ success: true, worked: Boolean(job), jobId: job?.id ?? null }, { status: job && !job.finishedAt ? 202 : 200 });
    }
    if (!sameOrigin(req)) throw new AnalysisProblem("Request origin is not allowed.", 403);
    if (!id) throw new AnalysisProblem("A valid analysis job ID is required.", 400, "INVALID_JOB_ID");
    const owner = await identity(req);
    if (!owner) throw new AnalysisProblem("Sign in or restore your guest session to continue.", 401, "ANALYSIS_SESSION_REQUIRED");
    const updated = await advanceAnalysis(id, owner, req.nextUrl.searchParams.get("resume") === "true");
    if (!updated) throw new AnalysisProblem("Analysis job not found.", 404);
    return progressResponse(updated);
  } catch (error) {
    return errorResponse(error, id);
  } finally {
    analysisDebug("PATCH finished", { job: id, worker, durationMs: Date.now() - started });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    if (!sameOrigin(req)) throw new AnalysisProblem("Request origin is not allowed.", 403);
    const id = req.nextUrl.searchParams.get("jobId");
    const owner = await identity(req);
    if (!owner || !id || !z.uuid().safeParse(id).success) throw new AnalysisProblem("Analysis job not found.", 404);
    const cancelled = await cancelAnalysis(id, owner);
    if (!cancelled) throw new AnalysisProblem("Analysis job not found.", 404);
    return progressResponse(cancelled);
  } catch (error) {
    return errorResponse(error);
  }
}
